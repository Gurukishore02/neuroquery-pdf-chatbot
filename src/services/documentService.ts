import { apiClient } from './api.ts';
import { DocumentInfo, SampleDocumentItem } from '../types.ts';

export interface DocumentsListResponse {
  documents: DocumentInfo[];
}

export interface SamplesListResponse {
  samples: SampleDocumentItem[];
}

export interface DeleteDocumentResponse {
  deleted: boolean;
  id: string;
}

export const documentService = {
  async getDocuments(): Promise<DocumentInfo[]> {
    const { data } = await apiClient.get<DocumentsListResponse>('/api/documents');
    return Array.isArray(data.documents) ? data.documents : [];
  },

  async getSamples(): Promise<SampleDocumentItem[]> {
    const { data } = await apiClient.get<SamplesListResponse>('/api/samples');
    return Array.isArray(data.samples) ? data.samples : [];
  },

  async getDocument(documentId: string): Promise<DocumentInfo> {
    const { data } = await apiClient.get<DocumentInfo>(`/api/documents/${encodeURIComponent(documentId)}`);
    return data;
  },

  async uploadDocument(file: File): Promise<DocumentInfo> {
    const formData = new FormData();
    formData.append('file', file);
    const { data } = await apiClient.post<DocumentInfo>('/api/documents/upload', formData);
    return data;
  },

  async analyzeDocument(file: File): Promise<DocumentInfo> {
    return documentService.uploadDocument(file);
  },

  async reindexDocument(documentId: string): Promise<DocumentInfo> {
    const { data } = await apiClient.post<DocumentInfo>(
      `/api/documents/${encodeURIComponent(documentId)}/reindex`,
    );
    return data;
  },

  async deleteDocument(documentId: string): Promise<DeleteDocumentResponse> {
    const { data } = await apiClient.delete<DeleteDocumentResponse>(
      `/api/documents/${encodeURIComponent(documentId)}`,
    );
    return data;
  },
};
