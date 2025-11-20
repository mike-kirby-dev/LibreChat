const { handleError } = require('@librechat/api');
const { logger } = require('@librechat/data-schemas');
const {
  EndpointURLs,
  EModelEndpoint,
  isAgentsEndpoint,
  parseCompactConvo,
} = require('librechat-data-provider');
const azureAssistants = require('~/server/services/Endpoints/azureAssistants');
const assistants = require('~/server/services/Endpoints/assistants');
const { processFiles } = require('~/server/services/Files/process');
const anthropic = require('~/server/services/Endpoints/anthropic');
const bedrock = require('~/server/services/Endpoints/bedrock');
const openAI = require('~/server/services/Endpoints/openAI');
const agents = require('~/server/services/Endpoints/agents');
const custom = require('~/server/services/Endpoints/custom');
const google = require('~/server/services/Endpoints/google');

const buildFunction = {
  [EModelEndpoint.openAI]: openAI.buildOptions,
  [EModelEndpoint.google]: google.buildOptions,
  [EModelEndpoint.custom]: custom.buildOptions,
  [EModelEndpoint.agents]: agents.buildOptions,
  [EModelEndpoint.bedrock]: bedrock.buildOptions,
  [EModelEndpoint.azureOpenAI]: openAI.buildOptions,
  [EModelEndpoint.anthropic]: anthropic.buildOptions,
  [EModelEndpoint.assistants]: assistants.buildOptions,
  [EModelEndpoint.azureAssistants]: azureAssistants.buildOptions,
};

async function buildEndpointOption(req, res, next) {
  const { endpoint, endpointType } = req.body;
  
  // DEBUG: Log all incoming requests to this middleware
  console.log('[buildEndpointOption] MIDDLEWARE HIT', {
    endpoint,
    endpointType,
    hasFiles: !!(req.body.files && req.body.files.length),
    filesCount: req.body.files?.length || 0,
    hasRagFiles: !!(req.body.ragFiles && req.body.ragFiles.length),
    ragFilesCount: req.body.ragFiles?.length || 0
  });
  
  let parsedBody;
  try {
    parsedBody = parseCompactConvo({ endpoint, endpointType, conversation: req.body });
  } catch (error) {
    logger.warn(
      `Error parsing conversation for endpoint ${endpoint}${error?.message ? `: ${error.message}` : ''}`,
    );
    return handleError(res, { text: 'Error parsing conversation' });
  }

  const appConfig = req.config;
  if (appConfig.modelSpecs?.list && appConfig.modelSpecs?.enforce) {
    /** @type {{ list: TModelSpec[] }}*/
    const { list } = appConfig.modelSpecs;
    const { spec } = parsedBody;

    if (!spec) {
      return handleError(res, { text: 'No model spec selected' });
    }

    const currentModelSpec = list.find((s) => s.name === spec);
    if (!currentModelSpec) {
      return handleError(res, { text: 'Invalid model spec' });
    }

    if (endpoint !== currentModelSpec.preset.endpoint) {
      return handleError(res, { text: 'Model spec mismatch' });
    }

    try {
      currentModelSpec.preset.spec = spec;
      if (currentModelSpec.iconURL != null && currentModelSpec.iconURL !== '') {
        currentModelSpec.preset.iconURL = currentModelSpec.iconURL;
      }
      parsedBody = parseCompactConvo({
        endpoint,
        endpointType,
        conversation: currentModelSpec.preset,
      });
    } catch (error) {
      logger.error(`Error parsing model spec for endpoint ${endpoint}`, error);
      return handleError(res, { text: 'Error parsing model spec' });
    }
  }

  try {
    const isAgents =
      isAgentsEndpoint(endpoint) || req.baseUrl.startsWith(EndpointURLs[EModelEndpoint.agents]);
    const builder = isAgents
      ? (...args) => buildFunction[EModelEndpoint.agents](req, ...args)
      : buildFunction[endpointType ?? endpoint];

    // TODO: use object params
    req.body.endpointOption = await builder(endpoint, parsedBody, endpointType);

    // Handle ragFiles separately - don't process as regular attachments
    if (req.body.ragFiles && Array.isArray(req.body.ragFiles)) {
      console.log('[buildEndpointOption] Processing ragFiles array', {
        ragFilesCount: req.body.ragFiles.length,
        ragFileIds: req.body.ragFiles.map(f => f.file_id),
        endpoint,
        isAgents
      });
      req.body.endpointOption.ragFiles = req.body.ragFiles;
    }

    // CRITICAL FIX: Filter RAG files for BOTH agents and non-agents endpoints
    if (req.body.files && Array.isArray(req.body.files)) {
      console.log('[buildEndpointOption] Processing files array', {
        totalFiles: req.body.files.length,
        fileTypes: req.body.files.map(f => ({ file_id: f.file_id, type: f.type, source: f.source, embedded: f.embedded })),
        endpoint,
        isAgents
      });

      // Filter out RAG files from regular file processing for ALL endpoints
      const nonRagFiles = req.body.files.filter(file => {
        const isRagFile = file.source === 'custom_rag';
        if (isRagFile) {
          console.log('[buildEndpointOption] FILTERING OUT RAG FILE from attachments', {
            file_id: file.file_id,
            filename: file.filename,
            source: file.source,
            embedded: file.embedded,
            endpoint,
            isAgents
          });
        }
        return !isRagFile;
      });

      if (nonRagFiles.length > 0) {
        console.log('[buildEndpointOption] Processing non-RAG files as attachments', {
          nonRagFilesCount: nonRagFiles.length,
          nonRagFileIds: nonRagFiles.map(f => f.file_id),
          endpoint,
          isAgents
        });
        req.body.endpointOption.attachments = processFiles(nonRagFiles);
      }
    }

    next();
  } catch (error) {
    logger.error(
      `Error building endpoint option for endpoint ${endpoint} with type ${endpointType}`,
      error,
    );
    return handleError(res, { text: 'Error building endpoint option' });
  }
}

module.exports = buildEndpointOption;
