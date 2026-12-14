/**
 * VOTC-225 TC-060 / TC-061 regression: Cloud embedding providers unaffected.
 *
 * Proves that adding the 'local' embedding provider did not change the
 * pre-existing cloud behavior:
 *  - openai / ollama / custom cloud providers still embed with the same
 *    HTTP request/response contract.
 *  - ChatGPT subscription is still rejected for embeddings with the same
 *    localized message.
 *  - ApiConnection.testConnection() still succeeds for cloud providers.
 *
 * @jest-environment node
 */
import { ApiConnection, EmbeddingProvider } from '../../src/shared/apiConnection';

describe('VOTC-225 TC-060: cloud embedding providers unaffected', () => {
  const originalFetch = global.fetch;

  afterEach(() => {
    global.fetch = originalFetch;
    jest.restoreAllMocks();
  });

  it('openai provider still embeds with unchanged request/response contract', async () => {
    const provider = new EmbeddingProvider('openai', 'text-embedding-3-small', 'https://api.openai.com/v1', 'test-key', 1536);
    const mockFetch = jest.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ data: [{ embedding: [0.1, 0.2, 0.3, 0.4] }] }),
    });
    global.fetch = mockFetch as unknown as typeof fetch;

    const result = await provider.generateEmbedding('hello world');
    const openaiVec = Array.from(result.vector);
    [0.1, 0.2, 0.3, 0.4].forEach((expected, i) => expect(openaiVec[i]).toBeCloseTo(expected));
    expect(result.dimensions).toBe(4);
    expect(result.provider).toBe('openai');

    // Unchanged HTTP contract: POST {baseUrl}/embeddings with Bearer auth, model, input, dimensions, input_type
    const [url, init] = mockFetch.mock.calls[0];
    expect(url).toBe('https://api.openai.com/v1/embeddings');
    expect(init.method).toBe('POST');
    expect(init.headers.Authorization).toBe('Bearer test-key');
    const body = JSON.parse(init.body);
    expect(body.model).toBe('text-embedding-3-small');
    expect(body.input).toBe('hello world');
    expect(body.dimensions).toBe(1536);
    expect(body.input_type).toBe('passage');
  });

  it('ollama provider still embeds via its unchanged local-HTTP contract', async () => {
    const provider = new EmbeddingProvider('ollama', 'nomic-embed-text', 'http://localhost:11434', '', 768);
    const mockFetch = jest.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ embedding: [0.5, 0.6] }),
    });
    global.fetch = mockFetch as unknown as typeof fetch;

    const result = await provider.generateEmbedding('hello');
    const ollamaVec = Array.from(result.vector);
    [0.5, 0.6].forEach((expected, i) => expect(ollamaVec[i]).toBeCloseTo(expected));
    expect(result.provider).toBe('ollama');

    const [url, init] = mockFetch.mock.calls[0];
    expect(url).toBe('http://localhost:11434/api/embeddings');
    expect(JSON.parse(init.body)).toEqual({ model: 'nomic-embed-text', prompt: 'hello' });
  });

  it('custom OpenAI-compatible provider still embeds unchanged', async () => {
    const provider = new EmbeddingProvider('custom', 'my-model', 'https://my-compatible.example/v1', 'k', 1024);
    const mockFetch = jest.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ data: [{ embedding: [1, 2] }] }),
    });
    global.fetch = mockFetch as unknown as typeof fetch;

    const result = await provider.generateEmbedding('text');
    expect(result.dimensions).toBe(2);
    const [url] = mockFetch.mock.calls[0];
    expect(url).toBe('https://my-compatible.example/v1/embeddings');
  });

  it('ChatGPT subscription is still rejected for embeddings with the existing message', async () => {
    const conn = new ApiConnection({
      type: 'openai_chatgpt',
      baseUrl: 'https://api.openai.com/v1',
      key: '',
      model: 'gpt-4o',
      forceInstruct: false,
      overwriteContext: false,
      customContext: 8192,
    } as never, {}, null);
    await expect(conn.embed('test text')).rejects.toThrow('ChatGPT subscriptions do not support embeddings. Select a separate embedding provider.');
  });

  it('cloud ApiConnection.testConnection still succeeds (unchanged baseline path)', async () => {
    const conn = new ApiConnection({
      type: 'openai',
      baseUrl: 'https://api.openai.com/v1',
      key: 'test-key',
      model: 'gpt-4',
      forceInstruct: false,
      overwriteContext: false,
      customContext: 8192,
    }, {}, null);
    (conn as unknown as { complete: unknown }).complete = jest.fn().mockResolvedValue('OK');
    const result = await conn.testConnection();
    expect(result.success).toBe(true);
  });
});
