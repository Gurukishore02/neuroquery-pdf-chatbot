import axios, { AxiosError } from 'axios';

const rawBaseUrl = import.meta.env.VITE_API_BASE_URL;

export const API_BASE_URL =
  typeof rawBaseUrl === 'string' ? rawBaseUrl.trim().replace(/\/+$/, '') : '';

export const apiClient = axios.create({
  baseURL: API_BASE_URL,
});

interface BackendErrorPayload {
  status?: unknown;
  error?: unknown;
  message?: unknown;
}

function extractAxiosErrorMessage(error: AxiosError): string | null {
  const data = error.response?.data as BackendErrorPayload | undefined;
  const detailedMessage = typeof data?.message === 'string' ? data.message.trim() : '';
  const errorLabel = typeof data?.error === 'string' ? data.error.trim() : '';

  if (detailedMessage) {
    return detailedMessage;
  }
  if (errorLabel) {
    return errorLabel;
  }

  const httpStatus = error.response?.status;
  if (typeof httpStatus === 'number') {
    const statusText = error.response?.statusText?.trim();
    return statusText
      ? `Request failed with HTTP ${httpStatus} (${statusText}).`
      : `Request failed with HTTP ${httpStatus}.`;
  }

  if (!error.response && error.code === 'ERR_NETWORK') {
    return 'Network Error: Unable to reach the Spring Boot backend (ensure it is running on port 8080).';
  }

  return null;
}

apiClient.interceptors.response.use(
  (response) => response,
  (error) => {
    if (axios.isAxiosError(error)) {
      const backendMessage = extractAxiosErrorMessage(error);
      if (backendMessage) {
        error.message = backendMessage;
      }
    }
    return Promise.reject(error);
  },
);

export function getApiErrorMessage(error: unknown, fallbackMessage: string): string {
  if (axios.isAxiosError(error)) {
    const backendMessage = extractAxiosErrorMessage(error);
    if (backendMessage) {
      return backendMessage;
    }
  }
  if (error instanceof Error && error.message.trim()) {
    return error.message;
  }
  return fallbackMessage;
}
