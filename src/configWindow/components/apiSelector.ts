import {ipcRenderer } from 'electron';
import './ChatGPTSettings';
import { Config } from '../../shared/Config';
import { ApiConnection, player2BaseUrl, Connection } from '../../shared/apiConnection';

const template = document.createElement("template");

function defineTemplate(label: string){
    return `
    <link rel="stylesheet" href="../../public/configWindow/config.css">
    <style>
    </style>
    
    <div class="input-group">
        <label for="connection-api" data-i18n="connection.api_label">API</label>
        <select name="connection-api" id="connection-api">
            <option value="openrouter" data-i18n="api.openrouter">OpenRouter</option>
            <option value="ooba" data-i18n="api.ooba">Text Gen WebUI (ooba)</option>
            <option value="openai" data-i18n="api.openai">OpenAI</option>
            <option value="openai_chatgpt" data-i18n="api.openai_chatgpt">OpenAI (ChatGPT subscription)</option>
            <option value="gemini" data-i18n="api.gemini">Google Gemini</option>
            <option value="glm" data-i18n="api.glm">GLM</option>
            <option value="deepseek" data-i18n="api.deepseek">DeepSeek</option>
            <option value="grok" data-i18n="api.grok">Grok (xAI)</option>
            <option value="nvidia" data-i18n="api.nvidia">NVIDIA NIM</option>
            <option value="player2" data-i18n="api.player2">Player2</option>
            <option value="novelai" data-i18n="api.novelai">NovelAI</option>
            <option value="custom" data-i18n="api.custom">Custom (OpenAI-compatible)</option>
            <option value="local" data-i18n="api.local">Local (all-MiniLM-L6-v2)</option>
        </select>
    </div>
    
    <div class="border">
        <div id="openrouter-menu">
            <h2 data-i18n="api.openrouter">OpenRouter</h2>

            <div class="input-group">
            <label for="api-key" data-i18n="connection.api_key">API Key</label>
            <br>
            <input type="password" id="openrouter-key">
            </div>
        
            <div class="input-group">
            <label for="openrouter-model" data-i18n="connection.model">Model</label>
            <input type="text" id="openrouter-model">
            <a href="https://openrouter.ai/models" target="_blank" data-i18n="connection.browse_models">Browse models..</a>
            </div>

            <div class="input-group">
            <input type="checkbox" id="openrouter-instruct-mode">
            <label for="openrouter-instruct-mode" data-i18n="connection.force_instruct">Force Instruct mode</label>
            </div>
        </div>

        <div id="ooba-menu">
            <h2 data-i18n="api.ooba">Text-Gen-WebUI (Ooba)</h2>

            <div class="input-group">
                <label for="ooba-url" data-i18n="connection.server_url">Server URL</label>
                <br>
                <input type="text" id="ooba-url">
                <br>
            </div>
        
        </div>

        <div id="openai-menu">
            <h2 data-i18n="api.openai">OpenAI</h2>

            <div class="input-group">
            <label for="api-key" data-i18n="connection.api_key">API Key</label>
            <br>
            <input type="password" id="openai-key">
            </div>
        
            <div class="input-group">
            <label for="openai-model-select" data-i18n="connection.model">Model</label>
            <select id="openai-model-select">
                <option value="gpt-3.5-turbo">GPT-3.5 Turbo (Recommended)</option>
                <option value="gpt-4o">GPT-4-o</option>
            </select>
            </div>
        </div>

        <div id="chatgpt-menu" style="display:none"><chatgpt-settings></chatgpt-settings></div>

        <div id="gemini-menu">
            <h2 data-i18n="api.gemini">Google Gemini</h2>

            <div class="input-group">
            <label for="api-key" data-i18n="connection.api_key">API Key</label>
            <br>
            <input type="password" id="gemini-key">
            </div>
        
            <div class="input-group">
            <label for="gemini-model" data-i18n="connection.model">Model</label>
            <input type="text" id="gemini-model" placeholder="e.g. gemini-2.5-pro">
            </div>
        </div>

        <div id="glm-menu">
            <h2 data-i18n="api.glm">GLM</h2>

            <div class="input-group">
            <label for="api-key" data-i18n="connection.api_key">API Key</label>
            <br>
            <input type="password" id="glm-key">
            </div>
        
            <div class="input-group">
            <label for="glm-model-select" data-i18n="connection.model">Model</label>
            <select id="glm-model-select">
                <option value="glm-4.6">GLM-4.6</option>
                <option value="glm-4.5">GLM-4.5</option>
                <option value="glm-4.5-x">GLM-4.5-X</option>
                <option value="glm-4.5-flash">GLM-4.5-Flash</option>
                <option value="glm-4.5-air">GLM-4.5-Air</option>
                <option value="glm-4.5-airx">GLM-4.5-AirX</option>
            </select>
            </div>
        </div>

        <div id="deepseek-menu">
            <h2 data-i18n="api.deepseek">DeepSeek</h2>
            <div class="input-group">
            <label for="api-key" data-i18n="connection.api_key">API Key</label>
            <br>
            <input type="password" id="deepseek-key">
            </div>
            <div class="input-group">
            <label for="deepseek-model" data-i18n="connection.model">Model</label>
            <input type="text" id="deepseek-model" placeholder="e.g. deepseek-v4-flash">
            </div>
        </div>

        <div id="grok-menu">
            <h2 data-i18n="api.grok">Grok (xAI)</h2>
            <div class="input-group">
            <label for="api-key" data-i18n="connection.api_key">API Key</label>
            <br>
            <input type="password" id="grok-key">
            </div>
            <div class="input-group">
            <label for="grok-model-select" data-i18n="connection.model">Model</label>
            <select id="grok-model-select">
                <option value="grok-4-1-fast-reasoning">Grok-4.1 Fast Reasoning</option>
                <option value="grok-4-1-fast-non-reasoning">Grok-4.1 Fast Non-Reasoning</option>
                <option value="grok-4-fast-reasoning">Grok-4 Fast Reasoning</option>
                <option value="grok-4-fast-non-reasoning">Grok-4 Fast Non-Reasoning</option>
                <option value="grok-4-0709">Grok-4 (0709)</option>
                <option value="grok-3">Grok-3</option>
                <option value="grok-3-mini">Grok-3 Mini</option>
                <option value="grok-code-fast-1">Grok Code Fast 1</option>
                <option value="grok-2-vision-1212">Grok-2 Vision</option>
                <option value="grok-2-1212">Grok-2</option>
                <option value="grok-2-latest">Grok-2 (Latest)</option>
                <option value="grok-beta">Grok Beta (Fast)</option>
            </select>
            </div>
        </div>

        <div id="nvidia-menu">
            <h2 data-i18n="api.nvidia">NVIDIA NIM</h2>
            <div class="input-group">
                <label for="api-key" data-i18n="connection.api_key">API Key</label>
                <br>
                <input type="password" id="nvidia-key">
            </div>
            <div class="input-group">
                <label for="nvidia-model" data-i18n="connection.model">Model</label>
                <input type="text" id="nvidia-model">
                <a href="https://build.nvidia.com/explore/discover" target="_blank" data-i18n="connection.browse_models">Browse models..</a>
            </div>
        </div>

        <div id="player2-menu">
            <h2 data-i18n="api.player2">Player2</h2>
            <div class="input-group" style="display: none;">
                <label for="api-key" data-i18n="connection.api_key">API Key</label>
                <br>
                <input type="password" id="player2-key">
            </div>
            <div class="input-group">
                <label for="player2-model-input" data-i18n="connection.model">Model</label>
                <input type="text" list="player2-models" id="player2-model-input" name="player2-model-input" />
                <datalist id="player2-models">
                </datalist>
            </div>
            <div class="input-group">
                <p data-i18n="connection.player2_info"></p>
                <button type="button" id="player2-download-button" data-i18n="connection.player2_download_button" data-i18n-title="connection.player2_download_tooltip"></button>
            </div>
        </div>

        <div id="novelai-menu">
            <h2 data-i18n="api.novelai">NovelAI</h2>
            <div class="input-group">
                <label for="novelai-password" data-i18n="connection.novelai_password"></label>
                <br>
                <input type="password" id="novelai-password">
                <p class="tooltip" data-i18n-title="connection.novelai_password_tooltip"></p>
            </div>
            <div class="input-group">
                <label for="novelai-model-input" data-i18n="connection.novelai_model"></label>
                <input type="text" list="novelai-models" id="novelai-model-input" name="novelai-model-input" />
                <datalist id="novelai-models">
                </datalist>
            </div>
        </div>
        <div id="custom-menu">
            <h2 data-i18n="api.custom">Custom (Openai-compatible) endpoint</h2>

            <div class="input-group">
                <label for="custom-url" data-i18n="connection.server_url">Server URL</label>
                <br>
                <input type="text" id="custom-url">
            </div>
            <div class="input-group">
                <label for="custom-key" data-i18n="connection.api_key">API Key</label>
                <br>
                <input type="password" id="custom-key">
            </div>
            <div class="input-group">
                <label for="custom-model" data-i18n="connection.model">Model</label>
                <br>
                <input type="text" id="custom-model">
            </div>
    
        </div>

        <hr>
        <div id="context-size-fields">
            <input type="checkbox" id="overwrite-context"/>
            <label data-i18n="connection.overwrite_context">Overwrite context size</label> <br>
            <input type="number" id="custom-context" min="0" style="width: 10%;"/>
        </div>

        <div id="embedding-dim-fields">
            <div class="input-group">
                <label for="embedding-dimension-enabled" data-i18n="memory_constellation.embedding_dimension" data-i18n-title="memory_constellation.embedding_dimension_tooltip">Embedding Dimension</label>
                <div style="display: flex; align-items: center; gap: 8px;">
                    <input type="checkbox" id="embedding-dimension-enabled" data-i18n-title="memory_constellation.embedding_dimension_enabled_tooltip" />
                    <input type="number" id="embedding-dimension-input" min="1" max="8192" step="1" value="1536" disabled />
                </div>
            </div>
            <div class="input-group">
                <label for="embedding-input-type" data-i18n="memory_constellation.embedding_input_type" data-i18n-title="memory_constellation.embedding_input_type_tooltip">Input type (optional)</label>
                <select id="embedding-input-type">
                    <option value="">(default)</option>
                    <option value="query">query</option>
                    <option value="passage">passage</option>
                    <option value="document">document</option>
                </select>
            </div>
        </div>

  <button type="button" id="connection-test-button" data-i18n="connection.test_connection">Test Connection</button> <span id="connection-test-span"></span>
`
}



class ApiSelector extends HTMLElement{
    label!: string;
    confID!: string;
    shadow!: any;
    typeSelector!: HTMLSelectElement;
    checkbox!: HTMLInputElement;

    openaiDiv!: HTMLDivElement;
    oobaDiv!: HTMLDivElement;
    openrouterDiv!: HTMLDivElement;
    customDiv!: HTMLDivElement;
    geminiDiv!: HTMLDivElement;
    glmDiv!: HTMLDivElement;
    deepseekDiv!: HTMLDivElement;
    grokDiv!: HTMLDivElement;
    nvidiaDiv!: HTMLDivElement;
    player2Div!: HTMLDivElement;
    novelaiDiv!: HTMLDivElement;

    openaiKeyInput!: HTMLInputElement;
    openaiModelSelect!: HTMLSelectElement;

    geminiKeyInput!: HTMLInputElement;
    geminiModelInput!: HTMLInputElement;

    glmKeyInput!: HTMLInputElement;
    glmModelSelect!: HTMLSelectElement;
    deepseekKeyInput!: HTMLInputElement;
    deepseekModelInput!: HTMLInputElement;
    grokKeyInput!: HTMLInputElement;
    grokModelSelect!: HTMLSelectElement;
    nvidiaKeyInput!: HTMLInputElement;
    nvidiaModelInput!: HTMLInputElement;
    player2KeyInput!: HTMLInputElement;
    player2ModelInput!: HTMLInputElement;
    player2ModelDatalist!: HTMLDataListElement;

    oobaUrlInput!: HTMLInputElement;
    oobaUrlConnectButton!: HTMLButtonElement;

    openrouterKeyInput!: HTMLInputElement;
    openrouterModelInput!: HTMLInputElement;
    openrouterInstructModeCheckbox!: HTMLInputElement;

    customUrlInput!: HTMLInputElement;
    customKeyInput!: HTMLInputElement;
    customModelInput!: HTMLInputElement;

    testConnectionButton!: HTMLButtonElement;
    testConnectionSpan!: HTMLSpanElement;

    overwriteContextCheckbox!: HTMLInputElement;
    customContextNumber!: HTMLInputElement;

    embeddingDimFields!: HTMLDivElement;
    embeddingDimensionEnabled!: HTMLInputElement;
    embeddingDimensionInput!: HTMLInputElement;
    embeddingInputType!: HTMLSelectElement;

    novelaiPasswordInput!: HTMLInputElement;
    novelaiModelInput!: HTMLInputElement;
    novelaiModelDatalist!: HTMLDataListElement;

    languageUpdateHandler!: () => void;

    constructor(){
        super();
        this.label = this.getAttribute("label")!;
        this.confID = this.getAttribute("confID")!;

        this.languageUpdateHandler = () => this.updateTranslation();

        this.shadow = this.attachShadow({mode: "open"});
        template.innerHTML = defineTemplate(this.label);
        this.shadow.append(template.content.cloneNode(true));
        this.checkbox = this.shadow.querySelector("input")! as HTMLInputElement;

        this.typeSelector = this.shadow.querySelector("#connection-api")! as HTMLSelectElement;

        this.openaiDiv = this.shadow.querySelector("#openai-menu")!;
        this.oobaDiv = this.shadow.querySelector("#ooba-menu")!;
        this.openrouterDiv = this.shadow.querySelector("#openrouter-menu")!;
        this.customDiv = this.shadow.querySelector("#custom-menu")!;
        this.geminiDiv = this.shadow.querySelector("#gemini-menu")!;
        this.glmDiv = this.shadow.querySelector("#glm-menu")!;
        this.deepseekDiv = this.shadow.querySelector("#deepseek-menu")!;
        this.grokDiv = this.shadow.querySelector("#grok-menu")!;
        this.nvidiaDiv = this.shadow.querySelector("#nvidia-menu")!;
        this.player2Div = this.shadow.querySelector("#player2-menu")!;
        this.novelaiDiv = this.shadow.querySelector("#novelai-menu")!;

        this.openaiKeyInput = this.shadow.querySelector("#openai-key")! as HTMLInputElement;
        this.openaiModelSelect = this.shadow.querySelector("#openai-model-select")! as HTMLSelectElement;

        this.geminiKeyInput = this.shadow.querySelector("#gemini-key")! as HTMLInputElement;
        this.geminiModelInput = this.shadow.querySelector("#gemini-model")! as HTMLInputElement;

        this.glmKeyInput = this.shadow.querySelector("#glm-key")! as HTMLInputElement;
        this.glmModelSelect = this.shadow.querySelector("#glm-model-select")! as HTMLSelectElement;
        this.deepseekKeyInput = this.shadow.querySelector("#deepseek-key")! as HTMLInputElement;
        this.deepseekModelInput = this.shadow.querySelector("#deepseek-model")! as HTMLInputElement;
        this.grokKeyInput = this.shadow.querySelector("#grok-key")! as HTMLInputElement;
        this.grokModelSelect = this.shadow.querySelector("#grok-model-select")! as HTMLSelectElement;
        this.nvidiaKeyInput = this.shadow.querySelector("#nvidia-key")! as HTMLInputElement;
        this.nvidiaModelInput = this.shadow.querySelector("#nvidia-model")! as HTMLInputElement;
        this.player2KeyInput = this.shadow.querySelector("#player2-key")! as HTMLInputElement;
        this.player2ModelInput = this.shadow.querySelector("#player2-model-input")! as HTMLInputElement;
        this.player2ModelDatalist = this.shadow.querySelector("#player2-models")! as HTMLDataListElement;

        this.oobaUrlInput = this.shadow.querySelector("#ooba-url")! as HTMLInputElement;
        this.oobaUrlConnectButton = this.shadow.querySelector("#ooba-url-connect")! as HTMLButtonElement;

        this.openrouterKeyInput = this.shadow.querySelector("#openrouter-key")! as HTMLInputElement;
        this.openrouterModelInput = this.shadow.querySelector("#openrouter-model")! as HTMLInputElement;
        this.openrouterInstructModeCheckbox = this.shadow.querySelector("#openrouter-instruct-mode")! as HTMLInputElement;

        this.customUrlInput = this.shadow.querySelector("#custom-url")! as HTMLInputElement;
        this.customKeyInput = this.shadow.querySelector("#custom-key")! as HTMLInputElement;
        this.customModelInput = this.shadow.querySelector("#custom-model")! as HTMLInputElement;

        this.testConnectionButton = this.shadow.querySelector("#connection-test-button")! as HTMLButtonElement;
        this.testConnectionSpan = this.shadow.querySelector("#connection-test-span")! as HTMLSpanElement;

        this.overwriteContextCheckbox = this.shadow.querySelector("#overwrite-context")! as HTMLInputElement;
        this.customContextNumber = this.shadow.querySelector("#custom-context")! as HTMLInputElement;

        this.embeddingDimFields = this.shadow.querySelector("#embedding-dim-fields")!;
        this.embeddingDimensionEnabled = this.shadow.querySelector("#embedding-dimension-enabled")! as HTMLInputElement;
        this.embeddingDimensionInput = this.shadow.querySelector("#embedding-dimension-input")! as HTMLInputElement;
        this.embeddingInputType = this.shadow.querySelector("#embedding-input-type")! as HTMLSelectElement;

        this.novelaiPasswordInput = this.shadow.querySelector("#novelai-password")! as HTMLInputElement;
        this.novelaiModelInput = this.shadow.querySelector("#novelai-model-input")! as HTMLInputElement;
        this.novelaiModelDatalist = this.shadow.querySelector("#novelai-models")! as HTMLDataListElement;
    }


    static get observedAttributes(){
        return ["name", "confID", "label", "data-i18n"]
    }

    async connectedCallback(){
        const confID: string = this.confID;

        let config = await ipcRenderer.invoke('get-config');

        // Handle localization
        this.updateTranslation();

        // Listen for language changes
        ipcRenderer.on('update-language', this.languageUpdateHandler);

        let apiConfig = config[confID].connection;
        // ChatGPT subscriptions cannot produce embeddings, so a saved subscription type is
        // not valid for the embedding config. Fall back to OpenAI and persist the change.
        if (confID === 'embeddingApiConnectionConfig' && apiConfig.type === 'openai_chatgpt') {
            apiConfig.type = 'openai';
            ipcRenderer.send('config-change-nested-nested', confID, 'connection', 'type', 'openai');
        }


        this.typeSelector.value = apiConfig.type;
        this.displaySelectedApiBox();

        if (apiConfig.type === 'player2') {
            this._populatePlayer2Models();
        }

        if (apiConfig.type === 'novelai') {
            this._populateNovelaiModels();
        }

        // 从apiKeys字段中加载所有API类型的配置（如果存在）
        const apiKeys = apiConfig.apiKeys || {};

        // 加载OpenAI配置
        if (apiKeys.openai) {
            this.openaiKeyInput.value = apiKeys.openai.key || "";
            this.openaiModelSelect.value = apiKeys.openai.model || "";
        } else if(apiConfig.type == "openai"){
            this.openaiKeyInput.value = apiConfig.key;
            this.openaiModelSelect.value = apiConfig.model;
        }

        // 加载OOBA配置
        if (apiKeys.ooba) {
            this.oobaUrlInput.value = apiKeys.ooba.baseUrl || "";
        } else if(apiConfig.type == "ooba"){
            this.oobaUrlInput.value = apiConfig.key;
        }

        // 加载OpenRouter配置
        if (apiKeys.openrouter) {
            this.openrouterKeyInput.value = apiKeys.openrouter.key || "";
            this.openrouterModelInput.value = apiKeys.openrouter.model || "";
        } else if(apiConfig.type == "openrouter"){
            this.openrouterKeyInput.value = apiConfig.key;
            this.openrouterModelInput.value = apiConfig.model;
        }

        // 加载Custom配置
        // Prefer the authoritative connection (apiConfig) for the ACTIVE type so the
        // fields reflect the saved connection (including the key). Only fall back to the
        // per-type apiKeys cache when custom is NOT the active type.
        if(apiConfig.type == "custom"){
            this.customUrlInput.value = apiConfig.baseUrl;
            this.customKeyInput.value = apiConfig.key;
            this.customModelInput.value = apiConfig.model;
        } else if (apiKeys.custom) {
            this.customUrlInput.value = apiKeys.custom.baseUrl || "";
            this.customKeyInput.value = apiKeys.custom.key || "";
            this.customModelInput.value = apiKeys.custom.model || "";
        }

        // 加载Gemini配置
        if (apiKeys.gemini) {
            this.geminiKeyInput.value = apiKeys.gemini.key || "";
            this.geminiModelInput.value = apiKeys.gemini.model || "";
        } else if(apiConfig.type == "gemini"){
            this.geminiKeyInput.value = apiConfig.key;
            this.geminiModelInput.value = apiConfig.model;
        }

        // 加载GLM配置
        if (apiKeys.glm) {
            this.glmKeyInput.value = apiKeys.glm.key || "";
            this.glmModelSelect.value = apiKeys.glm.model || "";
        } else if(apiConfig.type == "glm"){
            this.glmKeyInput.value = apiConfig.key;
            this.glmModelSelect.value = apiConfig.model;
        }

        // 加载DeepSeek配置
        if (apiKeys.deepseek) {
            this.deepseekKeyInput.value = apiKeys.deepseek.key || "";
            this.deepseekModelInput.value = apiKeys.deepseek.model || "";
        } else if(apiConfig.type == "deepseek"){
            this.deepseekKeyInput.value = apiConfig.key;
            this.deepseekModelInput.value = apiConfig.model;
        }

        // 加载Grok配置
        if (apiKeys.grok) {
            this.grokKeyInput.value = apiKeys.grok.key || "";
            this.grokModelSelect.value = apiKeys.grok.model || "";
        } else if(apiConfig.type == "grok"){
            this.grokKeyInput.value = apiConfig.key;
            this.grokModelSelect.value = apiConfig.model;
        }

        // 加载NVIDIA配置
        if (apiKeys.nvidia) {
            this.nvidiaKeyInput.value = apiKeys.nvidia.key || "";
            this.nvidiaModelInput.value = apiKeys.nvidia.model || "";
        } else if(apiConfig.type == "nvidia"){
            this.nvidiaKeyInput.value = apiConfig.key;
            this.nvidiaModelInput.value = apiConfig.model;
        }

        // 加载Player2配置
        if (apiKeys.player2) {
            this.player2KeyInput.value = apiKeys.player2.key || "";
            this.player2ModelInput.value = apiKeys.player2.model || "";
        } else if(apiConfig.type == "player2"){
            this.player2KeyInput.value = apiConfig.key;
            this.player2ModelInput.value = apiConfig.model;
        }

        // 加载NovelAI配置
        if (apiKeys.novelai) {
            this.novelaiPasswordInput.value = apiKeys.novelai.key || "";
            this.novelaiModelInput.value = apiKeys.novelai.model || "";
        } else if(apiConfig.type == "novelai"){
            this.novelaiPasswordInput.value = apiConfig.key;
            this.novelaiModelInput.value = apiConfig.model;
        }

        this.openrouterInstructModeCheckbox.checked = apiConfig.forceInstruct;

        this.overwriteContextCheckbox.checked = apiConfig.overwriteContext;
        this.customContextNumber.value = apiConfig.customContext;

        // Context size is irrelevant for embeddings; hide it for the embedding config.
        if (confID === 'embeddingApiConnectionConfig') {
            const contextFields = this.shadow.querySelector('#context-size-fields');
            if (contextFields) {
                (contextFields as HTMLElement).style.display = 'none';
                const hr = (contextFields as HTMLElement).previousElementSibling;
                if (hr && hr.tagName === 'HR') (hr as HTMLElement).style.display = 'none';
            }
        }

        // Embedding-only controls: show only for the embedding config.
        if (confID === 'embeddingApiConnectionConfig') {
            this.embeddingDimFields.style.display = 'block';
            this.embeddingDimensionEnabled.checked = !!apiConfig.useCustomEmbeddingDimension;
            if (apiConfig.embeddingDimension) {
                this.embeddingDimensionInput.value = String(apiConfig.embeddingDimension);
            }
            this.embeddingInputType.value = apiConfig.embeddingInputType || '';
            this.toggleEmbeddingDimension();
        } else {
            this.embeddingDimFields.style.display = 'none';
        }
        if (confID === 'embeddingApiConnectionConfig') {
            const contextFields = this.shadow.querySelector('#context-size-fields');
            if (contextFields) {
                (contextFields as HTMLElement).style.display = 'none';
                const hr = (contextFields as HTMLElement).previousElementSibling;
                if (hr && hr.tagName === 'HR') (hr as HTMLElement).style.display = 'none';
            }
        }



        this.typeSelector.addEventListener("change", (e: any) => {
            console.debug(confID)

            this.displaySelectedApiBox();

            if (this.typeSelector.value === 'player2') {
                this._populatePlayer2Models();
            }

            if (this.typeSelector.value === 'novelai') {
                this._populateNovelaiModels();
            }

            switch(this.typeSelector.value){
                case 'openai_chatgpt':
                    ipcRenderer.send('config-change-nested', this.confID, 'connection', {
                        type: 'openai_chatgpt', baseUrl: 'https://api.openai.com/v1', key: '',
                        model: (this.shadow.querySelector('chatgpt-settings') as any).model || '',
                        forceInstruct: false, overwriteContext: this.overwriteContextCheckbox.checked,
                        customContext: Number(this.customContextNumber.value)
                    });
                    void (this.shadow.querySelector('chatgpt-settings') as any).refreshModels();
                    break;
                case 'novelai':
                    this.saveNovelaiConfig();
                    break;
                case 'openai':
                    this.saveOpenaiConfig();
                break;
                case 'ooba':
                    this.saveOobaConfig();
                break;
                case 'openrouter':
                    this.saveOpenrouterConfig();
                break;
                case 'gemini':
                    this.saveGeminiConfig();
                break;
                case 'glm':
                    this.saveGlmConfig();
                break;
                case 'deepseek':
                    this.saveDeepseekConfig();
                break;
                case 'grok':
                    this.saveGrokConfig();
                break;
                case 'nvidia':
                    this.saveNvidiaConfig();
                break;
                case 'player2':
                    this.savePlayer2Config();
                break;
                case 'custom':
                    this.saveCustomConfig();
                    break;
                case 'local':
                    // Local provider: no baseUrl/key needed. Persist type + fixed model.
                    ipcRenderer.send('config-change-nested', this.confID, 'connection', {
                        type: 'local', baseUrl: '', key: '', model: 'all-MiniLM-L6-v2',
                        // VOTC-225 (TC-081): pin the local model's native 384 dims so
                        // getEffectiveEmbeddingDimension() never falls back to 1536 —
                        // otherwise re-index recreates the vec0 index at 1536 and every
                        // 384-dim local embed insert fails with a dimension mismatch.
                        embeddingDimension: 384, useCustomEmbeddingDimension: true,
                        forceInstruct: false, overwriteContext: this.overwriteContextCheckbox.checked,
                        customContext: Number(this.customContextNumber.value)
                    });
                    break;
            }

        });

        this.openaiDiv.addEventListener("change", (e:any) =>{
            this.saveOpenaiConfig();
        })

        this.oobaDiv.addEventListener("change", (e:any) =>{
            this.saveOobaConfig();
        })

        this.openrouterDiv.addEventListener("change", (e:any) =>{
            this.saveOpenrouterConfig();
        })

        this.customDiv.addEventListener("change", (e:any) =>{
            this.saveCustomConfig();
        })

        this.novelaiDiv.addEventListener("change", (e:any) =>{
            this.saveNovelaiConfig();
        })
        this.geminiDiv.addEventListener("change", (e:any) =>{
            this.saveGeminiConfig();
        })

        this.glmDiv.addEventListener("change", (e:any) =>{
            this.saveGlmConfig();
        })

        this.deepseekDiv.addEventListener("change", (e:any) =>{
            this.saveDeepseekConfig();
        })

        this.grokDiv.addEventListener("change", (e:any) =>{
            this.saveGrokConfig();
        })

        this.nvidiaDiv.addEventListener("change", (e:any) =>{
            this.saveNvidiaConfig();
        })

        this.player2Div.addEventListener("click", (e:any) =>{
            if (e.target.id === 'player2-download-button') {
                window.open('https://player2.game/', '_blank');
            }
        });

        this.player2Div.addEventListener("change", async (e:any) =>{
            await this.savePlayer2Config();
        })

        this.testConnectionButton.addEventListener('click', async (e:any) =>{
            //@ts-ignore
            config = await ipcRenderer.invoke('get-config');
            console.debug("--- API SELECTOR: Testing Connection ---");

            // Create a deep copy to avoid modifying the actual config object
            const configToLog = JSON.parse(JSON.stringify(config[this.confID]));
            // Redact sensitive information
            if (configToLog.connection && configToLog.connection.key) {
                configToLog.connection.key = "[REDACTED]";
            }
            console.debug("Using config:", configToLog);

            this.testConnectionSpan.innerText = "...";
            this.testConnectionSpan.style.color = "white";
            // ChatGPT subscriptions cannot produce embeddings; report it instead of
            // calling the chat-only subscription test endpoint.
            if (this.confID === 'embeddingApiConnectionConfig' && this.typeSelector.value === 'openai_chatgpt') {
                // @ts-ignore
                const t = (key: string, def: string) => window.LocalizationManager?.getTranslation(key, def) || def;
                this.testConnectionSpan.style.color = "red";
                this.testConnectionSpan.innerText = t('memory_constellation.embedding_chatgpt_unsupported',
                    'OpenAI (ChatGPT subscription) does not support embeddings. Please select a separate embedding provider.');
                return;
            }
            if (this.typeSelector.value === 'openai_chatgpt') {
                const response = await ipcRenderer.invoke('openai-chatgpt:test-connection', this.confID);
                const result = response.ok ? response.value : { success: false, errorMessage: response.error };
                this.testConnectionSpan.textContent = result.success ? 'Connection valid!' : result.errorMessage;
                this.testConnectionSpan.style.color = result.success ? 'green' : 'red';
                return;
            }

            // The embedding config tests the embedding endpoint, not chat completions.
            if (this.confID === 'embeddingApiConnectionConfig') {
                const conn = config[this.confID].connection;
                const payload: any = {
                    provider: conn.type,
                    model: conn.model,
                    baseUrl: conn.baseUrl,
                    apiKey: conn.key
                };
                if (conn.useCustomEmbeddingDimension && conn.embeddingDimension) {
                    payload.expectedDimension = conn.embeddingDimension;
                }
                if (conn.embeddingInputType) {
                    payload.embeddingInputType = conn.embeddingInputType;
                }
                const result = await ipcRenderer.invoke('test-embedding-connection', payload);
                console.debug("--- API SELECTOR: Embedding Test Result ---");
                console.debug(result);
                // @ts-ignore
                const t = (key: string, def: string) => window.LocalizationManager?.getTranslation(key, def) || def;
                if (result.success) {
                    this.testConnectionSpan.style.color = "green";
                    if (result.expectedDimension && result.dimensions === result.expectedDimension) {
                        this.testConnectionSpan.innerText = t('memory_constellation.embedding_test_success_matches', 'Connection successful. Model: {model}, Dimensions: {dimensions} (matches overwrite).')
                            .replace('{model}', result.model).replace('{dimensions}', String(result.dimensions));
                    } else {
                        this.testConnectionSpan.innerText = t('memory_constellation.embedding_test_success', 'Connection successful. Model: {model}, Dimensions: {dimensions}.')
                            .replace('{model}', result.model).replace('{dimensions}', String(result.dimensions));
                    }
                } else if (result.mismatch) {
                    this.testConnectionSpan.style.color = "red";
                    this.testConnectionSpan.innerText = t('memory_constellation.embedding_test_mismatch', 'Overwrite dimension mismatch: requested {requested} but model returned {returned}. Disable "Overwrite embedding dimension" or correct the value.')
                        .replace('{requested}', String(result.expectedDimension)).replace('{returned}', String(result.dimensions));
                } else {
                    this.testConnectionSpan.style.color = "red";
                    this.testConnectionSpan.innerText = result.message || t('memory_constellation.embedding_test_failed', 'Connection failed.');
                }
                return;
            }

            let con = new ApiConnection(config[this.confID].connection, config[this.confID].parameters, null);

            con.testConnection().then( (result) =>{

                console.debug("--- API SELECTOR: Test Result ---");
                console.debug(result)

                if(result.success){
                    this.testConnectionSpan.style.color = "green";

                    if(result.overwriteWarning){
                        this.testConnectionSpan.innerText = "Connection valid! Warning: context size couldn't be detected, overwrite context size will be used! (even if disabled!)";
                    }else{
                        this.testConnectionSpan.innerText = "Connection valid!";
                    }



                }
                else{
                    this.testConnectionSpan.style.color = "red";
                    this.testConnectionSpan.innerText = result.errorMessage!;
                    if (this.typeSelector.value === 'player2') {
                        // Render the actionable hint in the span instead of a blocking
                        // alert(); getTranslation falls back to English when the
                        // translations are not loaded, so the span is never empty.
                        // @ts-ignore
                        const hint = window.LocalizationManager?.getTranslation('connection.player2_connection_failed',
                            'Player2 connection failed. Please download the Player2 app from https://player2.game, ensure it is running in the background, and try again. No account is necessary.');
                        this.testConnectionSpan.innerText = `${result.errorMessage}\n${hint}`;
                    }
                }

            }).catch( (err) => {
                // An unexpected throw (e.g. a malformed config) must not leave the
                // span stuck on "...".
                console.error("--- API SELECTOR: Test Connection threw ---", err);
                this.testConnectionSpan.style.color = "red";
                this.testConnectionSpan.innerText = err instanceof Error ? err.message : String(err);
            });
        })

        this.toggleCustomContext();

        this.overwriteContextCheckbox.addEventListener('change', ()=>{
            this.toggleCustomContext();

            ipcRenderer.send('config-change-nested-nested', this.confID, "connection", "overwriteContext", this.overwriteContextCheckbox.checked);
        });

        this.customContextNumber.addEventListener('change', ()=>{
            ipcRenderer.send('config-change-nested-nested', this.confID, "connection", "customContext", this.customContextNumber.value);
        })

        this.embeddingDimensionEnabled.addEventListener('change', () => {
            this.toggleEmbeddingDimension();
            ipcRenderer.send('config-change-nested-nested', this.confID, "connection", "useCustomEmbeddingDimension", this.embeddingDimensionEnabled.checked);
        });

        this.embeddingDimensionInput.addEventListener('change', () => {
            const value = parseInt(this.embeddingDimensionInput.value, 10);
            if (isNaN(value) || value < 1) {
                this.embeddingDimensionInput.value = '1536';
                return;
            }
            ipcRenderer.send('config-change-nested-nested', this.confID, "connection", "embeddingDimension", value);
        });

        this.embeddingInputType.addEventListener('change', () => {
            ipcRenderer.send('config-change-nested-nested', this.confID, "connection", "embeddingInputType", this.embeddingInputType.value);
        });



    }
    toggleCustomContext(){
        if(this.overwriteContextCheckbox.checked){
            this.customContextNumber.style.opacity = "1";
            this.customContextNumber.disabled = false;
        }
        else{
            this.customContextNumber.style.opacity = "0.5";
            this.customContextNumber.disabled = true;
        }
    }

    toggleEmbeddingDimension(){
        this.embeddingDimensionInput.disabled = !this.embeddingDimensionEnabled.checked;
    }

    displaySelectedApiBox(){
        const subscription = this.typeSelector.value === 'openai_chatgpt';
        (this.shadow.querySelector('#chatgpt-menu') as HTMLElement).style.display = subscription ? 'block' : 'none';
        document.dispatchEvent(new CustomEvent('votc-provider-changed', { detail: { confID: this.confID, subscription } }));
        // Hide all divs first for simplicity and to prevent bugs
        this.openaiDiv.style.display = "none";
        this.oobaDiv.style.display = "none";
        this.openrouterDiv.style.display = "none";
        this.customDiv.style.display = "none";
        this.geminiDiv.style.display = "none";
        this.glmDiv.style.display = "none";
        this.deepseekDiv.style.display = "none";
        this.grokDiv.style.display = "none";
        this.nvidiaDiv.style.display = "none";
        this.player2Div.style.display = "none";
        this.novelaiDiv.style.display = "none";

        switch (this.typeSelector.value) {
            case 'openai':
                this.openaiDiv.style.display = "block";
                break;
            case 'ooba':
                this.oobaDiv.style.display = "block";
                break;
            case 'openrouter':
                this.openrouterDiv.style.display = "block";
                break;
            case 'custom':
                this.customDiv.style.display = "block";
                break;
            case 'gemini':
                this.geminiDiv.style.display = "block";
                break;
            case 'glm':
                this.glmDiv.style.display = "block";
                break;
            case 'deepseek':
                this.deepseekDiv.style.display = "block";
                break;
            case 'grok':
                this.grokDiv.style.display = "block";
                break;
            case 'nvidia':
                this.nvidiaDiv.style.display = "block";
                break;
            case 'player2':
                this.player2Div.style.display = "block";
                break;
            case 'novelai':
                this.novelaiDiv.style.display = "block";
                break;
            // 'local' requires no extra fields — all per-provider divs stay hidden.
            case 'local':
                break;
        }
    }

    saveAllApiConfigs() {
        console.log('Saving all API configurations...');

        // 保存所有API类型的配置
        this.saveOpenaiConfig();
        this.saveOobaConfig();
        this.saveNovelaiConfig();
        this.saveOpenrouterConfig();
        this.saveGeminiConfig();
        this.saveGlmConfig();
        this.saveDeepseekConfig();
        this.saveGrokConfig();
        this.saveNvidiaConfig();
        this.savePlayer2Config();
        this.saveCustomConfig();

        // 通知主进程所有API配置已更新
        const allConfigs = {
            openai: {
                key: this.openaiKeyInput.value,
                baseUrl: "https://api.openai.com/v1",
                model: this.openaiModelSelect.value
            },
            ooba: {
                key: this.oobaUrlInput.value ? 'ooba-placeholder-key' : '',
                baseUrl: this.oobaUrlInput.value,
                model: "string"
            },
            openrouter: {
                key: this.openrouterKeyInput.value,
                baseUrl: "https://openrouter.ai/api/v1",
                model: this.openrouterModelInput.value,
                forceInstruct: this.openrouterInstructModeCheckbox.checked
            },
            novelai: {
                key: this.novelaiPasswordInput.value,
                baseUrl: "https://api.novelai.net/v1",
                model: this.novelaiModelInput.value
            },
            gemini: {
                key: this.geminiKeyInput.value,
                baseUrl: "https://generativelanguage.googleapis.com/v1beta",
                model: this.geminiModelInput.value
            },
            glm: {
                key: this.glmKeyInput.value,
                baseUrl: "https://open.bigmodel.cn/api/paas/v4",
                model: this.glmModelSelect.value
            },
            deepseek: {
                key: this.deepseekKeyInput.value,
                baseUrl: "https://api.deepseek.com",
                model: this.deepseekModelInput.value
            },
            grok: {
                key: this.grokKeyInput.value,
                baseUrl: "https://api.x.ai/v1",
                model: this.grokModelSelect.value
            },
            nvidia: {
                key: this.nvidiaKeyInput.value,
                baseUrl: "https://integrate.api.nvidia.com/v1",
                model: this.nvidiaModelInput.value
            },
            player2: {
                key: this.player2KeyInput.value,
                baseUrl: player2BaseUrl,
                model: this.player2ModelInput.value
            },
            custom: {
                key: this.customKeyInput.value,
                baseUrl: this.customUrlInput.value,
                model: this.customModelInput.value
            }
        };

        // 发送所有API配置到主进程
        ipcRenderer.send('api-config-change', 'textGenerationApiConnectionConfig', 'all', allConfigs);
        ipcRenderer.send('api-config-change', 'summarizationApiConnectionConfig', 'all', allConfigs);
        ipcRenderer.send('api-config-change', 'actionsApiConnectionConfig', 'all', allConfigs);

        console.log('All API configurations saved and sent to main process');
    }

    saveOpenaiConfig(){
        const config = {
            type: "openai",
            baseUrl: "https://api.openai.com/v1",
            key: this.openaiKeyInput.value,
            model: this.openaiModelSelect.value,
            forceInstruct: this.openrouterInstructModeCheckbox.checked,
            overwriteContext: this.overwriteContextCheckbox.checked,
            customContext: this.customContextNumber.value
        };

        // 保存当前配置
        ipcRenderer.send('config-change-nested', this.confID, "connection", config);
    }


    //OOBA DIV
    saveOobaConfig(){
        const config = {
            type: "ooba",
            baseUrl: this.oobaUrlInput.value,
            key: this.oobaUrlInput.value ? "ooba-placeholder-key" : "",
            model: "string",
            forceInstruct: this.openrouterInstructModeCheckbox.checked,
            overwriteContext: this.overwriteContextCheckbox.checked,
            customContext: this.customContextNumber.value
        };

        // 保存当前配置
        ipcRenderer.send('config-change-nested', this.confID, "connection", config);
    }

    saveNovelaiConfig(){
        const config = {
            type: "novelai",
            baseUrl: "https://text.novelai.net/oa/v1/completions",
            key: this.novelaiPasswordInput.value,
            model: this.novelaiModelInput.value,
            overwriteContext: this.overwriteContextCheckbox.checked,
            customContext: this.customContextNumber.value
        };

        // 保存当前配置
        ipcRenderer.send('config-change-nested', this.confID, "connection", config);
    }

    //OPENROUTER DIV
    saveOpenrouterConfig(){
        const config = {
            type: "openrouter",
            baseUrl: "https://openrouter.ai/api/v1",
            key: this.openrouterKeyInput.value,
            model: this.openrouterModelInput.value,
            forceInstruct: this.openrouterInstructModeCheckbox.checked,
            overwriteContext: this.overwriteContextCheckbox.checked,
            customContext: this.customContextNumber.value
        };
        // 保存当前配置
        ipcRenderer.send('config-change-nested', this.confID, "connection", config);

        // 发送配置到主进程
        ipcRenderer.send('api-config-change', this.confID, 'openrouter', config);
    }

    saveCustomConfig(){
        const config = {
            type: "custom",
            baseUrl: this.customUrlInput.value,
            key: this.customKeyInput.value,
            model: this.customModelInput.value,
            forceInstruct: false,
            overwriteContext: this.overwriteContextCheckbox.checked,
            customContext: this.customContextNumber.value
        };
        // 保存当前配置
        ipcRenderer.send('config-change-nested', this.confID, "connection", config);

        // 发送配置到主进程
        ipcRenderer.send('api-config-change', this.confID, 'custom', config);
    }

    saveGeminiConfig(){
        const config = {
            type: "gemini",
            baseUrl: "https://generativelanguage.googleapis.com/v1beta",
            key: this.geminiKeyInput.value,
            model: this.geminiModelInput.value,
            forceInstruct: false,
            overwriteContext: this.overwriteContextCheckbox.checked,
            customContext: this.customContextNumber.value
        };
        // 保存当前配置
        ipcRenderer.send('config-change-nested', this.confID, "connection", config);
    }

    saveGlmConfig(){
        const config = {
            type: "glm",
            baseUrl: "https://open.bigmodel.cn/api/paas/v4",
            key: this.glmKeyInput.value,
            model: this.glmModelSelect.value,
            forceInstruct: false,
            overwriteContext: this.overwriteContextCheckbox.checked,
            customContext: this.customContextNumber.value
        };
        // 保存当前配置
        ipcRenderer.send('config-change-nested', this.confID, "connection", config);
    }

    saveDeepseekConfig(){
        const config = {
            type: "deepseek",
            baseUrl: "https://api.deepseek.com",
            key: this.deepseekKeyInput.value,
            model: this.deepseekModelInput.value,
            forceInstruct: false,
            overwriteContext: this.overwriteContextCheckbox.checked,
            customContext: this.customContextNumber.value
        };
        ipcRenderer.send('config-change-nested', this.confID, "connection", config);
    }

    saveGrokConfig(){
        const config = {
            type: "grok",
            baseUrl: "https://api.x.ai/v1",
            key: this.grokKeyInput.value,
            model: this.grokModelSelect.value,
            forceInstruct: false,
            overwriteContext: this.overwriteContextCheckbox.checked,
            customContext: this.customContextNumber.value
        };
        ipcRenderer.send('config-change-nested', this.confID, "connection", config);
    }

    saveNvidiaConfig(){
        const config = {
            type: "nvidia",
            baseUrl: "https://integrate.api.nvidia.com/v1",
            key: this.nvidiaKeyInput.value,
            model: this.nvidiaModelInput.value,
            forceInstruct: false,
            overwriteContext: this.overwriteContextCheckbox.checked,
            customContext: this.customContextNumber.value
        };
        ipcRenderer.send('config-change-nested', this.confID, "connection", config);
    }

    async savePlayer2Config(){
        const config = {
            type: "player2",
            baseUrl: player2BaseUrl,
            key: this.player2KeyInput.value,
            model: this.player2ModelInput.value,
            forceInstruct: false,
            overwriteContext: this.overwriteContextCheckbox.checked,
            customContext: this.customContextNumber.value
        };
        ipcRenderer.send('config-change-nested', this.confID, "connection", config);

        // Add a small delay to allow the main process to save the config file, then repopulate the models.
        await new Promise(resolve => setTimeout(resolve, 250));
        await this._populatePlayer2Models();
    }

    private async _populatePlayer2Models() {
        console.log("Populating Player2 models...");

        // Get the LATEST config from the main process to ensure we have the latest custom models
        const config = await ipcRenderer.invoke('get-config');
        const connectionConfig = config[this.confID]?.connection;

        if (!connectionConfig) {
            console.error("Could not get connection config for", this.confID);
            return;
        }

        // Create a connection object with the LATEST config
        const tempConnection = new ApiConnection(connectionConfig, config[this.confID]?.parameters, null);
        const models = await tempConnection.listModels();

        // Get the currently saved model to ensure it's selected
        const savedModel = connectionConfig.model;

        this.player2ModelDatalist.innerHTML = ''; // Clear existing options

        models.forEach((model: any) => {
            const option = document.createElement('option');
            option.value = model.id;
            let displayName = model.id;
            if (model.id === 'gpt-oss-120b') {
                displayName = "GPT-OSS-120B (Free)";
            }
            option.textContent = displayName;
            this.player2ModelDatalist.appendChild(option);
        });

        // Set the input's value to the currently saved model.
        if (savedModel) {
            this.player2ModelInput.value = savedModel;
        }
    }

    private async _populateNovelaiModels() {
        console.log("Populating NovelAI models...");

        // Get the LATEST config from the main process to ensure we have the latest models
        const config = await ipcRenderer.invoke('get-config');
        const connectionConfig = config[this.confID]?.connection;

        if (!connectionConfig) {
            console.error("Could not get connection config for", this.confID);
            return;
        }

        // Create a connection object with the LATEST config
        const tempConnection = new ApiConnection(connectionConfig, config[this.confID]?.parameters, null);
        const models = await tempConnection.listModels();

        // Get the currently saved model to ensure it's selected
        const savedModel = connectionConfig.model;

        this.novelaiModelDatalist.innerHTML = ''; // Clear existing options

        models.forEach((model: any) => {
            const option = document.createElement('option');
            option.value = model.id;
            option.textContent = model.id;
            this.novelaiModelDatalist.appendChild(option);
        });

        // Set the input's value to the currently saved model.
        if (savedModel) {
            this.novelaiModelInput.value = savedModel;
        }
    }

    public updateTranslation() {
        // @ts-ignore
        if (window.LocalizationManager) {
            // @ts-ignore
            window.LocalizationManager.applyTranslations(this.shadow);
        }
    }

    disconnectedCallback() {
        ipcRenderer.removeListener('update-language', this.languageUpdateHandler);
    }
}




customElements.define("config-api-selector", ApiSelector);
