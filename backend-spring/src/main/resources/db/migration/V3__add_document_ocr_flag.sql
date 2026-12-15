-- Add explicit OCR-required tracking flag for scanned/image-only PDFs.
ALTER TABLE documents
  ADD COLUMN IF NOT EXISTS ocr_required BOOLEAN NOT NULL DEFAULT false;
