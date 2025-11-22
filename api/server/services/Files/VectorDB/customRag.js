const axios = require('axios');
const FormData = require('form-data');
const fs = require('fs');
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

  // Support both {{VAR}} and ${VAR} syntax
  let result = template;

  // First, replace {{VAR}} syntax (double curly braces)
  result = result.replace(/\{\{([^}]+)\}\}/g, (match, varName) => {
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

  // Then, replace ${VAR} syntax (dollar sign with curly braces)
  result = result.replace(/\$\{([^}]+)\}/g, (match, varName) => {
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

  return result;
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
  // Map file properties to both lowercase and uppercase variable names
  const variables = {
    // Lowercase versions (for ${var} syntax)
    filename: file.filename,
    content: content,
    file_id: file.file_id,
    user: file.user,
    user_id: file.user,
    conversationId: file.conversationId,
    type: file.type,
    // Uppercase versions (for {{VAR}} syntax)
    FILENAME: file.filename,
    FILE_STREAM: content,
    FILE_ID: file.file_id,
    USER: file.user,
    USER_ID: file.user,
    CONVERSATION_ID: file.conversationId,
    TYPE: file.type,
  };

  // Start with the payload template - support both old and new structure
  let payload = config.endpoints?.upload?.payload || config.payload || {};

  console.log('[buildUploadPayload] Original payload template:', payload);

  // Transform all template variables in the payload
  payload = transformObject(payload, variables);

  console.log('[buildUploadPayload] Transformed payload:', payload);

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

  // Start with the payload template - support both old and new structure
  let payload = config.endpoints?.delete?.payload || config.payload || {};

  // Transform all template variables in the payload
  payload = transformObject(payload, variables);

  return payload;
}

/**
 * Upload file content to custom RAG API
 * @param {Object} file - File object with metadata
 * @param {Object} ragConfig - Custom RAG configuration
 * @returns {Promise<Object>} Upload result with file_id
 */
async function uploadToCustomRag(file, ragConfig) {
  try {
    console.log('[CustomRAG] Starting upload for file:', {
      filename: file.filename,
      file_id: file.file_id,
      user: file.user,
      ragConfigType: ragConfig.type
    });

    // Handle both old and new ragConfig structure
    // Default timeout to 10 minutes (600000ms) for large file uploads
    const uploadConfig = ragConfig.endpoints?.upload || {
      url: ragConfig.endpoint,
      method: ragConfig.method || 'POST',
      headers: ragConfig.headers || {},
      timeout: ragConfig.timeout || 600000,
      contentType: ragConfig.contentType || 'multipart/form-data'
    };

    console.log('[CustomRAG] Upload config:', {
      url: uploadConfig.url,
      method: uploadConfig.method,
      contentType: uploadConfig.contentType,
      hasHeaders: !!uploadConfig.headers
    });

    // Transform URL with variables
    const url = transformTemplate(uploadConfig.url, {
      filename: file.filename,
      file_id: file.file_id,
    });

    // Transform headers with environment variables
    const baseHeaders = transformObject(uploadConfig.headers || {}, {});

    let fetchOptions;

    // Check if we should use multipart/form-data (for binary file uploads)
    if (uploadConfig.contentType === 'multipart/form-data' || !ragConfig.payload) {
      console.log('[CustomRAG] Using multipart/form-data upload');

      // Log complete file object for debugging
      console.log('[CustomRAG] DEBUG - File object received:', {
        keys: Object.keys(file),
        path: file.path,
        filename: file.filename,
        file_id: file.file_id,
        type: file.type,
        user: file.user,
        conversationId: file.conversationId
      });

      if (!file.path) {
        const errorMsg = '[CustomRAG] CRITICAL ERROR: File path is missing from file object. Keys: ' + Object.keys(file).join(', ');
        console.error(errorMsg);
        throw new Error(errorMsg);
      }

      // Verify file exists on disk
      const fileExists = fs.existsSync(file.path);
      console.log('[CustomRAG] File existence check:', {
        path: file.path,
        exists: fileExists
      });

      if (!fileExists) {
        throw new Error(`[CustomRAG] File does not exist at path: ${file.path}`);
      }

      const stats = fs.statSync(file.path);
      console.log('[CustomRAG] File stats:', {
        size: stats.size,
        isFile: stats.isFile()
      });

      const formData = new FormData();

      // Use the same approach as built-in RAG - createReadStream
      const fileStream = fs.createReadStream(file.path);
      formData.append('file', fileStream, {
        filename: file.filename,
        contentType: file.type || 'application/octet-stream'
      });
      formData.append('file_id', file.file_id);
      formData.append('filename', file.filename);
      formData.append('user_id', file.user);
      if (file.conversationId) {
        formData.append('conversation_id', file.conversationId);
      }

      const formHeaders = formData.getHeaders();

      console.log('[CustomRAG] FormData prepared successfully', {
        hasFile: true,
        headers: Object.keys(formHeaders)
      });

      fetchOptions = {
        headers: {
          ...formHeaders,
          ...baseHeaders,
        },
        data: formData,
      };
    } else {
      console.log('[CustomRAG] Using JSON payload upload');

      // Read file content as binary for JSON payload
      const fileContent = fs.readFileSync(file.path, 'utf8');
      const payload = buildUploadPayload(ragConfig, file, fileContent);

      console.log('[CustomRAG] Payload built:', {
        hasPayload: !!payload,
        payloadKeys: Object.keys(payload)
      });

      fetchOptions = {
        headers: {
          'Content-Type': 'application/json',
          ...baseHeaders,
        },
        data: JSON.stringify(payload),
      };
    }

    // Add timeout support - use configured timeout or default to 10 minutes
    const timeout = uploadConfig.timeout || 600000;

    try {
      // Add retry logic
      const maxRetries = uploadConfig.retries || 3;
      let lastError;

      for (let attempt = 1; attempt <= maxRetries; attempt++) {
        try {
          console.log(`[CustomRAG] Upload attempt ${attempt}/${maxRetries}`, {
            url,
            method: uploadConfig.method
          });

          const response = await axios({
            method: uploadConfig.method || 'POST',
            url,
            timeout,
            ...fetchOptions,
          });

          console.log(`[CustomRAG] Response received:`, {
            status: response.status,
            statusText: response.statusText
          });

          const responseData = response.data;
          console.log('[CustomRAG] Response data received:', responseData);

          // Extract file_id from response using configured path
          const extractedFileId = extractFromResponse(
            responseData,
            uploadConfig.responseMapping?.file_id
          );

          logger.info('[CustomRAG] Upload successful, file_id:', extractedFileId);

          return {
            file_id: extractedFileId || file.file_id,
            response: responseData,
            // CRITICAL: Mark file as embedded for proper RAG filtering
            embedded: true,
            filepath: file.path,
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
    } catch (error) {
      console.error('[CustomRAG] Upload error:', error);
      throw error;
    }
  } catch (error) {
    console.error('[CustomRAG] Final upload error:', error);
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