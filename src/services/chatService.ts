import { apiClient } from './api.ts';
import { ChatMessage, RelatedVisual } from '../types.ts';

export interface ChatHistoryItem {
  role: 'user' | 'assistant';
  text: string;
}

export interface ChatMessagesResponse {
  messages: ChatMessage[];
}

export interface SendChatMessageRequest {
  documentId: string;
  question: string;
  history: ChatHistoryItem[];
}

export interface SendChatMessageResponse {
  answer: string;
  pageNumbers: number[];
  relevantExcerpt: string;
  isFoundInDocument: boolean;
  topic: string;
  suggestedFollowUps: string[];
  relatedVisuals?: RelatedVisual[];
}

export interface ClearChatResponse {
  success: boolean;
}

export const chatService = {
  async getChatHistory(documentId: string): Promise<ChatMessage[]> {
    const { data } = await apiClient.get<ChatMessagesResponse>(
      `/api/documents/${encodeURIComponent(documentId)}/chat`,
    );
    return Array.isArray(data.messages) ? data.messages : [];
  },

  async sendMessage(payload: SendChatMessageRequest): Promise<SendChatMessageResponse> {
    const { data } = await apiClient.post<SendChatMessageResponse>('/api/chat', payload);
    return data;
  },

  async clearChatHistory(documentId: string): Promise<ClearChatResponse> {
    const { data } = await apiClient.delete<ClearChatResponse>(
      `/api/documents/${encodeURIComponent(documentId)}/chat`,
    );
    return data;
  },
};
