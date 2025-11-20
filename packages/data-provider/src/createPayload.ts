import type * as t from './types';
import { EndpointURLs } from './config';
import * as s from './schemas';

export default function createPayload(submission: t.TSubmission) {
  const {
    isEdited,
    userMessage,
    isContinued,
    isTemporary,
    isRegenerate,
    conversation,
    editedContent,
    ephemeralAgent,
    endpointOption,
  } = submission;
  const { conversationId } = s.tConvoUpdateSchema.parse(conversation);
  const { endpoint: _e, endpointType } = endpointOption as {
    endpoint: s.EModelEndpoint;
    endpointType?: s.EModelEndpoint;
  };

  const endpoint = _e as s.EModelEndpoint;
  let server = `${EndpointURLs[s.EModelEndpoint.agents]}/${endpoint}`;
  if (s.isAssistantsEndpoint(endpoint)) {
    server =
      EndpointURLs[(endpointType ?? endpoint) as 'assistants' | 'azureAssistants'] +
      (isEdited ? '/modify' : '');
  }

  // Extract RAG files from userMessage.files and exclude them from message content
  let ragFiles: t.TRagFile[] = [];
  let processedUserMessage = { ...userMessage };
  
  if (userMessage.files && Array.isArray(userMessage.files)) {
    // Identify RAG files by source or embedded flag
    ragFiles = userMessage.files
      .filter((file: any) => file.source === 'custom_rag' || file.embedded === true)
      .map((file: any) => ({
        file_id: file.file_id,
        filename: file.filename,
        source: file.source || 'custom_rag',
      }));
    
    // Keep only non-RAG files for the message
    const nonRagFiles = userMessage.files.filter(
      (file: any) => file.source !== 'custom_rag' && file.embedded !== true
    );
    
    // Update the user message to exclude RAG files completely
    processedUserMessage.files = nonRagFiles && nonRagFiles.length > 0 ? nonRagFiles : undefined;
  }

  const payload: t.TPayload = {
    ...processedUserMessage,
    ...endpointOption,
    endpoint,
    isTemporary,
    isRegenerate,
    editedContent,
    conversationId,
    isContinued: !!(isEdited && isContinued),
    ephemeralAgent: s.isAssistantsEndpoint(endpoint) ? undefined : ephemeralAgent,
  };

  // DEBUG: Log payload structure before filtering messages
  console.log('[createPayload] DEBUG - Initial payload structure:', {
    hasMessages: !!payload.messages,
    messagesLength: payload.messages?.length,
    firstMessageContentLength: payload.messages?.[0]?.content?.length,
    firstMessageContentTypes: payload.messages?.[0]?.content?.map((c: any) => c.type),
    hasRagFiles: !!ragFiles.length,
    ragFilesCount: ragFiles.length,
  });

  // Filter RAG files from messages array content if present
  if (payload.messages && Array.isArray(payload.messages)) {
    payload.messages = payload.messages.map((message: any) => {
      if (message.content && Array.isArray(message.content)) {
        // DEBUG: Log content before filtering
        const contentBeforeFilter = message.content.map((c: any) => ({
          type: c.type,
          isFile: c.type === 'file',
          source: c.file?.source || c.metadata?.source,
        }));
        
        // Filter out file content blocks that are RAG files (identified by source or metadata)
        const filteredContent = message.content.filter((block: any) => {
          // Keep text and other non-file content blocks
          if (block.type !== 'file') {
            return true;
          }
          // Exclude file blocks with RAG identifiers
          if (block.file?.source === 'custom_rag' || block.metadata?.source === 'custom_rag' || block.metadata?.embedded === true) {
            console.log('[createPayload] DEBUG - Filtering out RAG file from content:', {
              type: block.type,
              source: block.file?.source || block.metadata?.source,
            });
            return false;
          }
          // Keep other file types (non-RAG)
          return true;
        });
        
        // DEBUG: Log filtering results
        console.log('[createPayload] DEBUG - Content filtering results:', {
          beforeCount: message.content.length,
          afterCount: filteredContent.length,
          filtered: contentBeforeFilter,
        });
        
        return {
          ...message,
          content: filteredContent,
        };
      }
      return message;
    });
  }

  // Add ragFiles to payload root level ONLY if any exist
  // RAG files must never appear in message.files or message.content
  if (ragFiles && ragFiles.length > 0) {
    payload.ragFiles = ragFiles;
  }

  // DEBUG: Log final payload
  console.log('[createPayload] DEBUG - Final payload:', {
    hasMessages: !!payload.messages,
    messagesLength: payload.messages?.length,
    firstMessageContentLength: payload.messages?.[0]?.content?.length,
    firstMessageContentTypes: payload.messages?.[0]?.content?.map((c: any) => c.type),
    hasRagFiles: !!payload.ragFiles,
    ragFilesCount: payload.ragFiles?.length,
  });

  return { server, payload };
}
