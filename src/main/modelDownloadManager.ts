/**
 * Model Download Manager — downloads the local embedding model
 * (all-MiniLM-L6-v2) from the Hugging Face Hub into votc_data/models/<model>.
 *
 * Design (VOTC-225, AD-1..AD-4):
 *  - Lives in the main process; the ONLY network path for the 'local' provider
 *    (EmbeddingProvider loads with local_files_only: true).
 *  - Single-flight: concurrent triggers (startup auto-download + user click +
 *    tab reload) coalesce onto one in-flight promise.
 *  - Downloads to <file>.part, verifies size, then atomically renames so a
 *    crash mid-download can never leave a loadable half-written model.
 *  - Progress is pushed to renderer windows via 'model-download-progress'.
 */

import fs from 'fs';
import path from 'path';
import { BrowserWindow } from 'electron';

/** Files required for transformers.js to load the model offline (quantized ONNX weights). */
const MODEL_FILES = [
    { name: 'config.json', size: undefined as number | undefined },
    { name: 'tokenizer.json', size: undefined as number | undefined },
    { name: 'tokenizer_config.json', size: undefined as number | undefined },
    { name: 'vocab.txt', size: undefined as number | undefined },
    { name: 'onnx/model_quantized.onnx', size: undefined as number | undefined },
];

const HF_BASE_URL = 'https://huggingface.co/Xenova/all-MiniLM-L6-v2/resolve/main/';
const MAX_RETRIES = 3;
const RETRY_DELAY_MS = 2000;

export type ModelDownloadState = 'not-downloaded' | 'downloading' | 'ready' | 'error';

export interface ModelDownloadProgress {
    state: ModelDownloadState;
    model: string;
    /** Overall percent across all files (0-100). */
    percent: number;
    /** File currently being downloaded, if any. */
    currentFile?: string;
    /** Human-readable detail (bytes downloaded, error message, etc.). */
    detail?: string;
    error?: string;
}
/** Internal test-only helper to reset state between tests. */
export function __resetLastError() {
    lastError = null;
    inFlight = null;
}

let inFlight: Promise<boolean> | null = null;
let lastError: string | null = null;

function modelDir(votcDataPath: string, model: string): string {
    return path.join(votcDataPath, 'models', model);
}

/** True when every required model file exists and is non-empty (no .part leftovers). */
export function isModelDownloaded(votcDataPath: string, model: string): boolean {
    const dir = modelDir(votcDataPath, model);
    if (!fs.existsSync(dir)) return false;
    for (const file of MODEL_FILES) {
        const filePath = path.join(dir, file.name);
        try {
            const stat = fs.statSync(filePath);
            if (!stat.isFile() || stat.size === 0) return false;
        } catch {
            return false;
        }
    }
    return true;
}

/** Current status for the UI (pull-based state; progress is push-based). */
export function getModelStatus(votcDataPath: string, model: string): ModelDownloadProgress {
    if (inFlight) {
        return { state: 'downloading', model, percent: 0 };
    }
    if (isModelDownloaded(votcDataPath, model)) {
        return { state: 'ready', model, percent: 100 };
    }
    if (lastError) {
        return { state: 'error', model, percent: 0, error: lastError };
    }
    return { state: 'not-downloaded', model, percent: 0 };
}

function broadcastProgress(progress: ModelDownloadProgress): void {
    for (const win of BrowserWindow.getAllWindows()) {
        if (!win.isDestroyed()) {
            win.webContents.send('model-download-progress', progress);
        }
    }
}

/** Download one file to <filePath>.part, verify size, then atomically rename. */
async function downloadFile(url: string, filePath: string, onProgress: (bytes: number, total: number) => void): Promise<void> {
    const partPath = filePath + '.part';
    let lastDelay = RETRY_DELAY_MS;
    for (let attempt = 0; attempt <= MAX_RETRIES; attempt++) {
        try {
            const response = await fetch(url, { redirect: 'follow' });
            if (!response.ok) {
                throw new Error(`HTTP ${response.status} ${response.statusText}`);
            }
            const total = Number(response.headers.get('content-length')) || 0;
            const reader = response.body!.getReader();
            const chunks: Buffer[] = [];
            let received = 0;
            while (true) {
                const { done, value } = await reader.read();
                if (done) break;
                chunks.push(Buffer.from(value));
                received += value.byteLength;
                onProgress(received, total);
            }
            const buffer = Buffer.concat(chunks);
            if (total > 0 && buffer.length !== total) {
                throw new Error(`Truncated download: expected ${total} bytes, got ${buffer.length}`);
            }
            if (buffer.length === 0) {
                throw new Error('Empty download');
            }
            fs.mkdirSync(path.dirname(filePath), { recursive: true });
            fs.writeFileSync(partPath, buffer);
            fs.renameSync(partPath, filePath); // atomic on same volume
            return;
        } catch (error: any) {
            // Never leave a partial .part file behind.
            try { fs.rmSync(partPath, { force: true }); } catch { /* ignore */ }
            if (attempt >= MAX_RETRIES) {
                throw new Error(`Failed to download ${path.basename(filePath)} after ${MAX_RETRIES + 1} attempts: ${error?.message || String(error)}`);
            }
            console.warn(`Model download: retry ${attempt + 1}/${MAX_RETRIES} for ${path.basename(filePath)} in ${lastDelay}ms: ${error?.message || String(error)}`);
            await new Promise(resolve => setTimeout(resolve, lastDelay));
            lastDelay *= 2;
        }
    }
}

/**
 * Ensure the model is present locally, downloading it if needed.
 * Resolves true when the model is ready, false when the download failed
 * (error is broadcast via 'model-download-progress' and kept in lastError).
 * Concurrent calls coalesce onto a single download (single-flight).
 */
export function ensureModelAvailable(votcDataPath: string, model: string): Promise<boolean> {
    if (isModelDownloaded(votcDataPath, model)) {
        return Promise.resolve(true);
    }
    if (inFlight) return inFlight;
    inFlight = (async () => {
        const dir = modelDir(votcDataPath, model);
        const totalFiles = MODEL_FILES.length;
        try {
            lastError = null;
            broadcastProgress({ state: 'downloading', model, percent: 0, detail: 'Starting download' });
            for (let i = 0; i < totalFiles; i++) {
                const file = MODEL_FILES[i];
                const filePath = path.join(dir, file.name);
                // Skip files already present from a previous partial run.
                try {
                    if (fs.statSync(filePath).size > 0) continue;
                } catch { /* not present — download it */ }
                const url = HF_BASE_URL + file.name;
                await downloadFile(url, filePath, (bytes, total) => {
                    const filePct = total > 0 ? (bytes / total) : 0;
                    const overall = Math.round(((i + filePct) / totalFiles) * 100);
                    broadcastProgress({
                        state: 'downloading',
                        model,
                        percent: Math.min(overall, 99),
                        currentFile: file.name,
                        detail: `${file.name}: ${bytes}${total > 0 ? ` / ${total}` : ''} bytes`
                    });
                });
            }
            if (!isModelDownloaded(votcDataPath, model)) {
                throw new Error('Model files incomplete after download.');
            }
            broadcastProgress({ state: 'ready', model, percent: 100, detail: 'Download complete' });
            console.log(`Model download: '${model}' is ready at ${dir}`);
            return true;
        } catch (error: any) {
            lastError = error?.message || String(error);
            console.error(`Model download failed for '${model}': ${lastError}`);
            broadcastProgress({ state: 'error', model, percent: 0, error: lastError ?? undefined });
            return false;
        } finally {
            inFlight = null;
        }
    })();
    return inFlight;
}
