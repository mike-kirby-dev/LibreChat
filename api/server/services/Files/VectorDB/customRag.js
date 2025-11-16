const fetch = require('node-fetch');
const logger = require('~/config/winston');

/**
 * Transform template variables in a string with actual values
 * @param {string} template - String containing ${variables}
 * @param {Object} variables - Object with variable values
 * @returns {string} Transformed string
 */
function transformTemplate(template, variables) {
  if (typeof template !== 'string') {
    return template;
  }

  return template.replace(/\$\{([^}]+)\}/g, (match, varName) => {
    // Check if it's an environment variable
    if (process.env[varName]) {
      return process.env[varName];
    }
    // Check if it's in the provided variables
    if (variables && variables[varName] !== undefined) {
      return variables[varName];
    }
    // Return the original match if not found
    return match;
  });
}

/**
 * Recursively transform all template variables in an object
 * @param {*} obj - Object to transform
 * @param {Object} variables - Variables to use for transformation
 * @returns {*} Transformed object
 */
function transformObject(obj, variables) {
  if (typeof obj === 'string') {
    return transformTemplate(obj, variables);
  }
  
  if (Array.isArray(obj)) {
    return obj.map(item => transformObject(item, variables));
  }
  
  if (obj && typeof obj === 'object') {
    const result = {};
    for (const [key, value] of Object.entries(obj)) {
      result[key] = transformObject(value, variables);
    }
    return result;
  }
  
  return obj;
}

/**
 * Extract value from response using JSONPath-like syntax
 * @param {Object} response - Response object
 * @param {string} path - Path to extract (e.g., "data.result.id")
 * @returns {*} Extracted value
 */
function extractFromResponse(response, path) {
  if (!path) {
    return response;
  }

  const parts = path.split('.');
  let current = response;

  for (const part of parts) {
    if (current === null || current === undefined) {
      return null;
    }
    current = current[part];
  }

  return current;
}

/**
 * Build the request payload for custom RAG upload
 * @param {Object} config - RAG configuration
 * @param {Object} file - File object with metadata
 * @param {string} content - File content
 * @returns {Object} Request payload
 */
function buildUploadPayload(config, file, content) {
  const variables = {
    filename: file.filename,
    content: content,
    file_id: file.file_id,
    user: file.user,
    conversationId: file.conversationId,
    type: file.type,
  };

  // Start with the payload template
  let payload = config.endpoints.upload.payload || {};
  
  // Transform all template variables in the payload
  payload = transformObject(payload, variables);

  return payload;
}

/**
 * Build the request payload for custom RAG delete
 * @param {Object} config - RAG configuration
 * @param {Object} file - File object with metadata
 * @returns {Object} Request payload
 */
function buildDeletePayload(config, file) {
  const variables = {
    filename: file.filename,
    file_id: file.file_id,
    user: file.user,
  };

  // Start with the payload template
  let payload = config.endpoints.delete.payload || {};
  
  // Transform all template variables in the payload
  payload = transformObject(payload, variables);

  return payload;
}

/**
 * Upload file content to custom RAG API
 * @param {Object} file - File object with metadata
 * @param {string} content - File content to upload
 * @param {Object} ragConfig - Custom RAG configuration
 * @returns {Promise<Object>} Upload result with file_id
 */
async function uploadToCustomRag(file, content, ragConfig) {
  try {
    logger.info('[CustomRAG] Starting upload for file:', file.filename);

    const uploadConfig = ragConfig.endpoints.upload;
    
    // Build the request payload
    const payload = buildUploadPayload(ragConfig, file, content);

    // Transform URL with variables
    const url = transformTemplate(uploadConfig.url, {
      filename: file.filename,
      file_id: file.file_id,
    });

    // Transform headers with environment variables
    const headers = transformObject(uploadConfig.headers || {}, {});

    // Prepare fetch options
    const fetchOptions = {
      method: uploadConfig.method || 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...headers,
      },
      body: JSON.stringify(payload),
    };

    // Add timeout support
    const timeout = uploadConfig.timeout || 30000;
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), timeout);

    try {
      // Add retry logic
      const maxRetries = uploadConfig.retries || 3;
      let lastError;

      for (let attempt = 1; attempt <= maxRetries; attempt++) {
        try {
          logger.debug(`[CustomRAG] Upload attempt ${attempt}/${maxRetries}`);
          
          const response = await fetch(url, {
            ...fetchOptions,
            signal: controller.signal,
          });

          clearTimeout(timeoutId);

          if (!response.ok) {
            const errorText = await response.text();
            throw new Error(
              `Custom RAG upload failed with status ${response.status}: ${errorText}`
            );
          }

          const responseData = await response.json();
          
          // Extract file_id from response using configured path
          const extractedFileId = extractFromResponse(
            responseData,
            uploadConfig.responseMapping?.file_id
          );

          logger.info('[CustomRAG] Upload successful, file_id:', extractedFileId);

          return {
            file_id: extractedFileId || file.file_id,
            response: responseData,
          };
        } catch (error) {
          lastError = error;
          if (attempt < maxRetries) {
            // Wait before retrying (exponential backoff)
            const delay = Math.min(1000 * Math.pow(2, attempt - 1), 10000);
            logger.warn(`[CustomRAG] Retry ${attempt} failed, waiting ${delay}ms:`, error.message);
            await new Promise(resolve => setTimeout(resolve, delay));
          }
        }
      }

      throw lastError;
    } finally {
      clearTimeout(timeoutId);
    }
  } catch (error) {
    logger.error('[CustomRAG] Upload error:', error);
    throw new Error(`Custom RAG upload failed: ${error.message}`);
  }
}

/**
 * Delete file from custom RAG API
 * @param {Object} file - File object with metadata
 * @param {Object} ragConfig - Custom RAG configuration
 * @returns {Promise<Object>} Delete result
 */
async function deleteFromCustomRag(file, ragConfig) {
  try {
    logger.info('[CustomRAG] Starting delete for file:', file.filename);

    const deleteConfig = ragConfig.endpoints.delete;

    if (!deleteConfig) {
      logger.warn('[CustomRAG] No delete endpoint configured, skipping deletion');
      return { success: true, skipped: true };
    }

    // Build the request payload
    const payload = buildDeletePayload(ragConfig, file);

    // Transform URL with variables
    const url = transformTemplate(deleteConfig.url, {
      filename: file.filename,
      file_id: file.file_id,
    });

    // Transform headers with environment variables
    const headers = transformObject(deleteConfig.headers || {}, {});

    // Prepare fetch options
    const fetchOptions = {
      method: deleteConfig.method || 'DELETE',
      headers: {
        'Content-Type': 'application/json',
        ...headers,
      },
    };

    // Add body if payload is not empty
    if (Object.keys(payload).length > 0) {
      fetchOptions.body = JSON.stringify(payload);
    }

    // Add timeout support
    const timeout = deleteConfig.timeout || 30000;
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), timeout);

    try {
      const response = await fetch(url, {
        ...fetchOptions,
        signal: controller.signal,
      });

      clearTimeout(timeoutId);

      if (!response.ok) {
        const errorText = await response.text();
        throw new Error(
          `Custom RAG delete failed with status ${response.status}: ${errorText}`
        );
      }

      const responseData = await response.json();
      
      logger.info('[CustomRAG] Delete successful');

      return {
        success: true,
        response: responseData,
      };
    } finally {
      clearTimeout(timeoutId);
    }
  } catch (error) {
    logger.error('[CustomRAG] Delete error:', error);
    throw new Error(`Custom RAG delete failed: ${error.message}`);
  }
}

module.exports = {
  uploadToCustomRag,
  deleteFromCustomRag,
  transformTemplate,
  transformObject,
  extractFromResponse,
};