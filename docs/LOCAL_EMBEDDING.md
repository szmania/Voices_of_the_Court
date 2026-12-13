# Local Embedding Setup Guide

This guide documents the local embedding model feature implementation for the VOTC project, which uses **all-MiniLM-L6-v2** as the default offline embedding model.

## Model Download

The application automatically downloads the **all-MiniLM-L6-v2** model weights to `votc_data/models/all-MiniLM-L6-v2/` on first run if not already present. The download is a single-flight operation that coalesces concurrent triggers (startup auto-download + user click + tab reload) to prevent duplicate downloads.

**Download Process:**
- Files are downloaded to `<file>.part` then atomically renamed after size verification
- Retry logic with backoff handles transient network failures (max 3 retries)
- Progress is broadcast via the `model-download-progress` IPC message to renderer windows
- Full download is ~23 MB for quantized weights (model_quantized.onnx ~23 MB)

## Configuration Defaults

Local embedding is enabled by default via **default_config.json** located at `default_userdata/configs/default_config.json`:

```json
{
  "actionsUseTextGenApi": "",
  "quickModelApiConnectionConfig": {
    "enabled": false,
    "url": "",
    "key": "",
    "timeout": 5000
  },
  "quickModelApiConnectionConfig": {
    "enabled": false,
    "url": "",
    "key": "",
    "timeout": 5000
  },
  "miningTemplateFilePath": "text/finance-text-medium.json",
  "modelApiConnectionConfig": {
    "enabled": false,
    "apiName": "openai-gpt-3.5-turbo",
    "apiKey": "",
    "apiUrl": "https://api.openai.com/v1",
    "model": "gpt-3.5-turbo",
    "engine": "gpt-3.5-turbo"
  },
  "summarizationUseTextGenApi": {
    "enabled": false,
    "apiName": "openai-gpt-3.5-turbo",
    "apiKey": "",
    "apiUrl": "https://api.openai.com/v1",
    "model": "gpt-3.5-turbo",
    "engine": "gpt-3.5-turbo"
  },
  "summarizationApiConnectionConfig": {
    "enabled": false,
    "apiName": "openai-gpt-3.5-turbo",
    "apiKey": "",
    "apiUrl": "https://api.openai.com/v1",
    "model": "gpt-3.5-turbo",
    "engine": "gpt-3.5-turbo"
  },
  "quickModelApiConnectionConfig": {
    "enabled": false,
    "url": "",
    "key": "",
    "timeout": 5000
  },
  "actionsApiConnectionConfig": {
    "enabled": false,
    "apiName": "openai-gpt-3.5-turbo",
    "apiKey": "",
    "apiUrl": "https://api.openai.com/v1",
    "model": "gpt-3.5-turbo",
    "engine": "gpt-3.5-turbo"
  },
  "embeddingApiConnectionConfig": {
    "type": "local",
    "model": "all-MiniLM-L6-v2",
    "embeddingDimension": 384,
    "useCustomEmbeddingDimension": true,
    "baseUrl": "",
    "apiKey": "",
    "apiUrl": "",
    "timeout": 5000
  }
}
```

## Memories Tab UI

The **Memories** tab in `memories.html` (lines 97-124) now includes:

### Local Embedding Toggle
- A checkbox to enable/disable the local embedding provider
- Visual indicator of connection status

### Download Progress UI
- Download progress bar during automatic download
- Retry button that appears on download failure
- Download complete indicator

### Dimension Mismatch Warning
- Warning banner when memories were embedded at a dimension different than the active model (e.g., upgrading from 1536 to 384)
- **Re-index** button to run vector database re-indexing for 384-dimension compatibility
- Visual indication of stored dimension count and required model dimension

## Technical Details

### EmbeddingProvider

The `EmbeddingProvider` class in `apiConnection.ts` uses `transformers.js` with:
- `local_files_only: true` to load from local disk
- `generateLocalEmbedding()`: Uses `mean pooling + L2 norm` of token embeddings to create 384-dim vectors
- `getLocalPipeline()`: Loads model files from `votc_data/models/<model>`

### Model Files Required

The following files must be present for the local pipeline to work:
1. `config.json`
2. `tokenizer.json`
3. `tokenizer_config.json`
4. `vocab.txt`
5. `onnx/model_quantized.onnx` (quantized MiniLM weights)

## Troubleshooting

### Download Failed
- Check network connectivity
- Verify you can access Hugging Face Hub
- The app will show a localized error with a retry button

### Dimension Mismatch
- Re-index the vector database using the provided **Re-index** button
- This safely drops the old vec0 index and rebuilds at the correct dimension (384)
- All base memory records (embodied/failed counts) are preserved

## Success Criteria

✅ Automatic model download for first-time users
✅ Offline functionality enabled by default
✅ Clear UI indication of download status
✅ Seamless transition for existing users with legacy dimensions
✅ Complete re-indexing workflow with memory preservation