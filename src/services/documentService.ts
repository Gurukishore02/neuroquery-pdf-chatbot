import { apiClient } from './api.ts';
import { DocumentInfo, SampleDocumentItem } from '../types.ts';

export interface DocumentsListResponse {
  documents: DocumentInfo[];
}

export interface SamplesListResponse {
  samples: SampleDocumentItem[];
}

export interface DocumentStatusResponse {
  documentId: string;
  status: 'queued' | 'processing' | 'ready' | 'error';
  textIndexReady: boolean;
  visualIndexReady: boolean;
  visualIndexStatus: 'queued' | 'processing' | 'ready' | 'error';
  indexedChunks: number;
  chunkCount: number;
  error?: string;
  visualIndexError?: string;
}

export interface ReindexDocumentResponse {
  id: string;
  indexingStatus: 'queued' | 'processing' | 'ready' | 'error';
  textIndexReady: boolean;
  visualIndexReady: boolean;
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

  async getDocumentStatus(documentId: string): Promise<DocumentStatusResponse> {
    const { data } = await apiClient.get<DocumentStatusResponse>(
      `/api/documents/${encodeURIComponent(documentId)}/status`,
    );
    return data;
  },

  async analyzeDocument(file: File): Promise<DocumentInfo> {
    const { data } = await apiClient.post<DocumentInfo>('/api/documents/analyze', file, {
      headers: {
        'Content-Type': 'application/pdf',
        'X-File-Name': encodeURIComponent(file.name),
      },
    });
    return data;
  },

  async reindexDocument(documentId: string): Promise<ReindexDocumentResponse> {
    const { data } = await apiClient.post<ReindexDocumentResponse>(
      `/api/documents/${encodeURIComponent(documentId)}/reindex`,
    );
    return data;
  },
};
