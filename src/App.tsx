import React, { useState, useEffect } from 'react';
import { Navbar } from './components/Navbar.tsx';
import { ChatArea } from './components/ChatArea.tsx';
import { PdfViewer } from './components/PdfViewer.tsx';
import { UploadModal } from './components/UploadModal.tsx';
import { DocumentInfo, ChatMessage, SampleDocumentItem, RelatedVisual } from './types.ts';
import { base64ToBlobUrl } from './utils/formatters.ts';
import { getApiErrorMessage } from './services/api.ts';
import { documentService } from './services/documentService.ts';
import { chatService } from './services/chatService.ts';

export default function App() {
  const [documents, setDocuments] = useState<DocumentInfo[]>(() => {
    try {
      return JSON.parse(localStorage.getItem('neuroquery-documents') || '[]');
    } catch {
      return [];
    }
  });
  const [selectedDocumentId, setSelectedDocumentId] = useState<string | null>(() => localStorage.getItem('neuroquery-selected-document'));
  const [conversations, setConversations] = useState<Record<string, ChatMessage[]>>(() => {
    try {
      return JSON.parse(localStorage.getItem('neuroquery-conversations') || '{}');
    } catch {
      return {};
    }
  });
  const document = documents.find((item) => item.id === selectedDocumentId) || null;
  const messages = document ? conversations[document.id] || [] : [];
  const [samples, setSamples] = useState<SampleDocumentItem[]>([]);
  const [isUploadModalOpen, setIsUploadModalOpen] = useState(false);
  const [isLoading, setIsLoading] = useState(false);
  const [isAnalyzingDoc, setIsAnalyzingDoc] = useState(false);
  const [loadingMessage, setLoadingMessage] = useState('');
  const [activeView, setActiveView] = useState<'chat' | 'pdf'>('chat');
  const [targetPage, setTargetPage] = useState<number | null>(null);
  const [highlightExcerpt, setHighlightExcerpt] = useState<string | null>(null);
  const [isPdfPanelOpen, setIsPdfPanelOpen] = useState(true);

  const selectDocument = async (documentId: string, openModalOnFail = true) => {
    try {
      setIsAnalyzingDoc(true);
      setLoadingMessage('Loading PDF document...');
      const existing = documents.find((item) => item.id === documentId);
      let selected = existing;
      if (!selected?.blobUrl) {
        const data = await documentService.getDocument(documentId);
        selected = {
          ...existing,
          id: data.id,
          name: data.name,
          size: data.size,
          pageCount: data.pageCount,
          summary: data.summary,
          suggestedQuestions: data.suggestedQuestions,
          uploadedAt: data.uploadedAt,
          indexingStatus: data.indexingStatus,
          textIndexReady: data.textIndexReady,
          visualIndexReady: data.visualIndexReady,
          visualIndexStatus: data.visualIndexStatus,
          indexedChunks: data.indexedChunks,
          ocrRequired: data.ocrRequired,
          indexingError: data.indexingError,
          visualIndexError: data.visualIndexError,
          blobUrl: data.base64 ? base64ToBlobUrl(data.base64) : undefined,
        };
        setDocuments((previous) => previous.map((item) => item.id === documentId ? selected! : item));
      }

      setSelectedDocumentId(documentId);
      setTargetPage(1);
      setHighlightExcerpt(null);
      setIsPdfPanelOpen(true);
      setIsUploadModalOpen(false);

      // Synchronize chat history from backend API (including empty arrays)
      try {
        const serverMessages = await chatService.getChatHistory(documentId);
        setConversations((previous) => ({
          ...previous,
          [documentId]: serverMessages,
        }));
      } catch (chatErr) {
        console.warn('Could not load chat history from server:', chatErr);
      }
    } catch (err) {
      console.error('Error selecting document:', err);
      if (openModalOnFail) setIsUploadModalOpen(true);
    } finally {
      setIsAnalyzingDoc(false);
      setLoadingMessage('');
    }
  };

  const selectSample = (sampleId: string) => selectDocument(sampleId);

  useEffect(() => {
    let cancelled = false;
    async function loadLibrary() {
      try {
        const [documentsResult, samplesResult] = await Promise.allSettled([
          documentService.getDocuments(),
          documentService.getSamples(),
        ]);
        const availableDocuments = documentsResult.status === 'fulfilled' ? documentsResult.value : [];
        if (samplesResult.status === 'fulfilled' && !cancelled) {
          setSamples(samplesResult.value);
        }
        if (cancelled) return;

        let storedDocuments: DocumentInfo[] = [];
        try {
          storedDocuments = JSON.parse(localStorage.getItem('neuroquery-documents') || '[]');
        } catch {
          storedDocuments = [];
        }
        const storedById = new Map(storedDocuments.map((item) => [item.id, item]));
        const library = availableDocuments.map((item) => ({ ...storedById.get(item.id), ...item }));
        setDocuments(library);

        const storedSelection = localStorage.getItem('neuroquery-selected-document');
        const nextDocumentId = library.some((item) => item.id === storedSelection)
          ? storedSelection
          : library[0]?.id || null;
        if (nextDocumentId) await selectDocument(nextDocumentId, false);
      } catch (err) {
        console.error('Failed to load document library:', err);
      }
    }
    loadLibrary();
    return () => { cancelled = true; };
  }, []);

  useEffect(() => {
    localStorage.setItem('neuroquery-documents', JSON.stringify(documents.map(({ blobUrl: _blobUrl, base64: _base64, ...item }) => item)));
  }, [documents]);

  useEffect(() => {
    localStorage.setItem('neuroquery-selected-document', selectedDocumentId || '');
  }, [selectedDocumentId]);

  useEffect(() => {
    localStorage.setItem('neuroquery-conversations', JSON.stringify(conversations));
  }, [conversations]);

  // Upload custom user PDF and append it to the existing library.
  const handleUploadCustomFile = async (file: File) => {
    setIsAnalyzingDoc(true);
    setLoadingMessage(`Uploading ${file.name} and indexing text...`);

    try {
      const analyzed = await documentService.uploadDocument(file);
      const blobUrl = URL.createObjectURL(file);

      const newDocument: DocumentInfo = {
        id: analyzed.id,
        name: analyzed.name || file.name,
        size: analyzed.size || file.size,
        pageCount: analyzed.pageCount ?? 0,
        summary: analyzed.summary || '',
        suggestedQuestions: analyzed.suggestedQuestions || [],
        blobUrl,
        uploadedAt: analyzed.uploadedAt || Date.now(),
        indexingStatus: analyzed.indexingStatus || 'ready',
        textIndexReady: analyzed.textIndexReady ?? false,
        visualIndexReady: analyzed.visualIndexReady ?? false,
        visualIndexStatus: analyzed.visualIndexStatus || 'queued',
        indexedChunks: analyzed.indexedChunks,
        ocrRequired: analyzed.ocrRequired,
        indexingError: analyzed.indexingError,
        visualIndexError: analyzed.visualIndexError,
      };

      setDocuments((previous) => [...previous.filter((item) => item.id !== newDocument.id), newDocument]);
      setSelectedDocumentId(newDocument.id);
      setTargetPage(1);
      setHighlightExcerpt(null);
      setIsPdfPanelOpen(true);
      setIsUploadModalOpen(false);
      setActiveView('chat');
    } catch (err: any) {
      console.error('Error uploading custom file:', err);
      throw err;
    } finally {
      setIsAnalyzingDoc(false);
      setLoadingMessage('');
    }
  };

  const handleRetryIndexing = async (documentId: string) => {
    let updated: DocumentInfo;
    try {
      updated = await documentService.reindexDocument(documentId);
    } catch (err) {
      throw new Error(getApiErrorMessage(err, 'Could not retry document indexing.'));
    }
    setDocuments((previous) =>
      previous.map((item) =>
        item.id === documentId
          ? {
              ...item,
              name: updated.name || item.name,
              size: updated.size ?? item.size,
              pageCount: updated.pageCount ?? item.pageCount,
              summary: updated.summary ?? item.summary,
              suggestedQuestions: updated.suggestedQuestions ?? item.suggestedQuestions,
              uploadedAt: updated.uploadedAt ?? item.uploadedAt,
              indexingStatus: updated.indexingStatus,
              textIndexReady: updated.textIndexReady,
              visualIndexReady: updated.visualIndexReady,
              visualIndexStatus: updated.visualIndexStatus,
              indexedChunks: updated.indexedChunks,
              ocrRequired: updated.ocrRequired,
              indexingError: updated.indexingError,
              visualIndexError: updated.visualIndexError,
              blobUrl: item.blobUrl || (updated.base64 ? base64ToBlobUrl(updated.base64) : undefined),
            }
          : item,
      ),
    );
  };

  // 4. Send question to Gemini PDF QA endpoint
  const handleSendMessage = async (questionText: string) => {
    if (!questionText.trim() || !document || !document.textIndexReady || isLoading) return;
    const documentId = document.id;
    const currentMessages = conversations[documentId] || [];

    const userMessage: ChatMessage = {
      id: `msg_${Date.now()}_u`,
      role: 'user',
      text: questionText.trim(),
      timestamp: Date.now(),
    };

    setConversations((previous) => ({
      ...previous,
      [documentId]: [...(previous[documentId] || []), userMessage],
    }));
    setIsLoading(true);

    try {
      const data = await chatService.sendMessage({
        documentId,
        question: questionText.trim(),
        history: currentMessages.slice(-6).map(({ role, text }) => ({ role, text })),
      });

      const assistantMessage: ChatMessage = {
        id: `msg_${Date.now()}_a`,
        role: 'assistant',
        text: data.answer,
        pageNumbers: data.pageNumbers,
        relevantExcerpt: data.relevantExcerpt,
        isFoundInDocument: data.isFoundInDocument,
        topic: data.topic,
        suggestedFollowUps: data.suggestedFollowUps,
        relatedVisuals: data.relatedVisuals as RelatedVisual[] | undefined,
        timestamp: Date.now(),
      };

      setConversations((previous) => ({
        ...previous,
        [documentId]: [...(previous[documentId] || []), assistantMessage],
      }));

      // If the answer cited pages, highlight the first cited page
      if (data.pageNumbers && data.pageNumbers.length > 0) {
        setTargetPage(data.pageNumbers[0]);
        if (data.relevantExcerpt) {
          setHighlightExcerpt(data.relevantExcerpt);
        }
      }
    } catch (err: any) {
      console.error('Chat error:', err);
      const errorMessage: ChatMessage = {
        id: `msg_${Date.now()}_err`,
        role: 'assistant',
        text: `Sorry, an error occurred: ${getApiErrorMessage(err, 'Could not reach the AI service.')}. Please try asking again.`,
        isError: true,
        timestamp: Date.now(),
      };
      setConversations((previous) => ({
        ...previous,
        [documentId]: [...(previous[documentId] || []), errorMessage],
      }));
    } finally {
      setIsLoading(false);
    }
  };

  // 5. Jump to page from citation pill
  const handlePageClick = (pageNumber: number, excerpt?: string) => {
    setTargetPage(pageNumber);
    if (excerpt) {
      setHighlightExcerpt(excerpt);
    }
    // Auto open PDF panel if closed so user sees the page
    setIsPdfPanelOpen(true);
    // On small screens, switch to PDF view so the user sees the page
    if (window.innerWidth < 1024) {
      setActiveView('pdf');
    }
  };

  const handleClearChat = async () => {
    if (!document) return;
    setConversations((previous) => ({ ...previous, [document.id]: [] }));
    setHighlightExcerpt(null);
    try {
      await chatService.clearChatHistory(document.id);
    } catch (clearErr) {
      console.warn('Could not clear chat history on server:', clearErr);
    }
  };

  const handleTogglePdfPanel = () => {
    setIsPdfPanelOpen((prev) => !prev);
  };

  return (
    <div className="h-screen w-screen flex flex-col bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100 overflow-hidden font-sans">
      {/* Top Navbar */}
      <Navbar
        document={document}
        onOpenUpload={() => setIsUploadModalOpen(true)}
        onClearChat={handleClearChat}
        messagesCount={messages.length}
        activeView={activeView}
        onViewChange={setActiveView}
        isPdfPanelOpen={isPdfPanelOpen}
        onTogglePdfPanel={handleTogglePdfPanel}
      />

      {/* Main Content Area */}
      <main className="flex-1 flex overflow-hidden relative">
        {/* Chat Pane */}
        <div
          className={`h-full flex flex-col transition-all duration-300 ease-in-out ${
            activeView === 'chat' ? 'flex' : 'hidden lg:flex'
          } ${document && isPdfPanelOpen ? 'w-full lg:w-1/2 xl:w-7/12' : 'w-full'}`}
        >
          <ChatArea
            document={document}
            messages={messages}
            isLoading={isLoading}
            onSendMessage={handleSendMessage}
            onPageClick={handlePageClick}
            onOpenUpload={() => setIsUploadModalOpen(true)}
            isPdfPanelOpen={isPdfPanelOpen}
            onTogglePdfPanel={handleTogglePdfPanel}
          />
        </div>

        {/* PDF Viewer Pane */}
        {document && (
          <div
            className={`h-full flex-col transition-all duration-300 ease-in-out ${
              activeView === 'pdf' ? 'flex w-full' : 'hidden'
            } ${isPdfPanelOpen ? 'lg:flex lg:w-1/2 xl:w-5/12' : 'lg:hidden'}`}
          >
            <PdfViewer
              document={document}
              targetPage={targetPage}
              highlightExcerpt={highlightExcerpt}
              onClearHighlight={() => setHighlightExcerpt(null)}
              onClosePanel={() => setIsPdfPanelOpen(false)}
            />
          </div>
        )}
      </main>

      {/* Upload & Sample Selector Modal */}
      <UploadModal
        isOpen={isUploadModalOpen}
        onClose={() => setIsUploadModalOpen(false)}
        samples={samples}
        documents={documents}
        selectedDocumentId={selectedDocumentId}
        onSelectDocument={selectDocument}
        onRetryIndexing={handleRetryIndexing}
        onSelectSample={selectSample}
        onUploadCustomFile={handleUploadCustomFile}
        isLoading={isAnalyzingDoc}
        loadingMessage={loadingMessage}
        hasActiveDoc={!!document}
      />
    </div>
  );
}
