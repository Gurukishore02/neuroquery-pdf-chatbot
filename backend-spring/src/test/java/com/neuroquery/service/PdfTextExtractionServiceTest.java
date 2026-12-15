package com.neuroquery.service;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

import com.neuroquery.dto.PdfExtractionResult;
import com.neuroquery.exception.PdfProcessingException;
import java.awt.image.BufferedImage;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import org.apache.pdfbox.cos.COSName;
import org.apache.pdfbox.cos.COSStream;
import org.apache.pdfbox.pdmodel.PDDocument;
import org.apache.pdfbox.pdmodel.PDPage;
import org.apache.pdfbox.pdmodel.PDPageContentStream;
import org.apache.pdfbox.pdmodel.encryption.AccessPermission;
import org.apache.pdfbox.pdmodel.encryption.StandardProtectionPolicy;
import org.apache.pdfbox.pdmodel.font.PDType1Font;
import org.apache.pdfbox.pdmodel.font.Standard14Fonts;
import org.apache.pdfbox.pdmodel.graphics.image.LosslessFactory;
import org.apache.pdfbox.pdmodel.graphics.image.PDImageXObject;
import org.apache.pdfbox.text.PDFTextStripper;
import org.junit.jupiter.api.Test;
import org.springframework.http.HttpStatus;

class PdfTextExtractionServiceTest {

  private final PdfTextExtractionService extractionService = new PdfTextExtractionService();

  @Test
  void extractsTextPageByPagePreservingPageNumbers() throws IOException {
    byte[] pdfBytes =
        createTextPdf(
            "Page one introduces NeuroQuery architecture.",
            "Page two covers PostgreSQL and pgvector indexing.",
            "Page three explains Apache PDFBox extraction.");

    PdfExtractionResult result = extractionService.extract(pdfBytes);

    assertFalse(result.requiresOcr());
    assertEquals(3, result.pageCount());
    assertEquals(3, result.pages().size());
    assertEquals(1, result.pages().get(0).pageNumber());
    assertTrue(result.pages().get(0).text().contains("NeuroQuery architecture"));
    assertEquals(2, result.pages().get(1).pageNumber());
    assertTrue(result.pages().get(1).text().contains("pgvector indexing"));
    assertEquals(3, result.pages().get(2).pageNumber());
    assertTrue(result.pages().get(2).text().contains("Apache PDFBox"));
  }

  @Test
  void marksImageOnlyPdfAsRequiringOcr() throws IOException {
    byte[] scannedPdf = createImageOnlyPdf();

    PdfExtractionResult result = extractionService.extract(scannedPdf);

    assertTrue(result.requiresOcr());
    assertEquals(1, result.pageCount());
    assertTrue(result.pages().get(0).hasImages());
    assertTrue(result.pages().get(0).text().isBlank());
    assertTrue(result.summary().contains("OCR required"));
  }

  @Test
  void rejectsPasswordProtectedPdfGracefully() throws IOException {
    byte[] encryptedPdf = createEncryptedPdf();

    PdfProcessingException ex =
        assertThrows(PdfProcessingException.class, () -> extractionService.extract(encryptedPdf));
    assertEquals(HttpStatus.UNPROCESSABLE_CONTENT, ex.getStatus());
    assertTrue(ex.getMessage().contains("Password-protected"));
  }

  @Test
  void rejectsCorruptedPdfGracefully() {
    byte[] corrupted = "%PDF-1.4\ncorrupted-binary-stream".getBytes(StandardCharsets.US_ASCII);

    PdfProcessingException ex =
        assertThrows(PdfProcessingException.class, () -> extractionService.extract(corrupted));
    assertEquals(HttpStatus.BAD_REQUEST, ex.getStatus());
  }

  @Test
  void stripsNullCharactersFromExtractedPagesAndSummaryWhilePreservingUnicode() throws IOException {
    byte[] pdfWithNulls = createPdfWithNullMappedChars("NeuroQueryX rYsumY data");

    // Verify raw PDFBox extraction on this fixture indeed emits NUL before sanitization
    try (PDDocument rawDoc = org.apache.pdfbox.Loader.loadPDF(pdfWithNulls)) {
      String rawExtracted = new PDFTextStripper().getText(rawDoc);
      assertTrue(rawExtracted.indexOf('\u0000') >= 0);
    }

    PdfExtractionResult result = extractionService.extract(pdfWithNulls);

    assertFalse(result.requiresOcr());
    assertEquals(1, result.pageCount());
    assertFalse(result.summary().contains("\u0000"));
    assertFalse(result.pages().get(0).text().contains("\u0000"));
    assertTrue(result.summary().contains("NeuroQuery résumé data"));
    assertTrue(result.pages().get(0).text().contains("NeuroQuery résumé data"));
  }

  @Test
  void treatsPageContainingOnlyNullCharactersAsRequiringOcr() throws IOException {
    byte[] nullOnlyPdf = createPdfWithNullMappedChars("XXX");

    PdfExtractionResult result = extractionService.extract(nullOnlyPdf);

    assertTrue(result.requiresOcr());
    assertFalse(result.summary().contains("\u0000"));
    assertEquals("", result.pages().get(0).text());
  }

  private byte[] createPdfWithNullMappedChars(String pageText) throws IOException {
    String cmap =
        """
        /CIDInit /ProcSet findresource begin
        12 dict begin
        begincmap
        /CMapType 2 def
        1 begincodespacerange
        <00> <FF>
        endcodespacerange
        2 beginbfchar
        <58> <0000>
        <59> <00E9>
        endbfchar
        endcmap
        CMapName currentdict /CMap defineresource pop
        end
        end
        """;

    try (PDDocument doc = new PDDocument();
        ByteArrayOutputStream out = new ByteArrayOutputStream()) {
      PDType1Font font = new PDType1Font(Standard14Fonts.FontName.HELVETICA);
      COSStream cmapStream = doc.getDocument().createCOSStream();
      try (OutputStream os = cmapStream.createOutputStream()) {
        os.write(cmap.getBytes(StandardCharsets.US_ASCII));
      }
      font.getCOSObject().setItem(COSName.TO_UNICODE, cmapStream);

      PDPage page = new PDPage();
      doc.addPage(page);
      try (PDPageContentStream cs = new PDPageContentStream(doc, page)) {
        cs.beginText();
        cs.setFont(font, 12);
        cs.newLineAtOffset(50, 700);
        cs.showText(pageText);
        cs.endText();
      }
      doc.save(out);
      return out.toByteArray();
    }
  }

  private byte[] createTextPdf(String... pageTexts) throws IOException {
    try (PDDocument doc = new PDDocument();
        ByteArrayOutputStream out = new ByteArrayOutputStream()) {
      PDType1Font font = new PDType1Font(Standard14Fonts.FontName.HELVETICA);
      for (String text : pageTexts) {
        PDPage page = new PDPage();
        doc.addPage(page);
        try (PDPageContentStream cs = new PDPageContentStream(doc, page)) {
          cs.beginText();
          cs.setFont(font, 12);
          cs.newLineAtOffset(50, 700);
          cs.showText(text);
          cs.endText();
        }
      }
      doc.save(out);
      return out.toByteArray();
    }
  }

  private byte[] createImageOnlyPdf() throws IOException {
    try (PDDocument doc = new PDDocument();
        ByteArrayOutputStream out = new ByteArrayOutputStream()) {
      PDPage page = new PDPage();
      doc.addPage(page);
      BufferedImage img = new BufferedImage(4, 4, BufferedImage.TYPE_INT_RGB);
      PDImageXObject pdImage = LosslessFactory.createFromImage(doc, img);
      try (PDPageContentStream cs = new PDPageContentStream(doc, page)) {
        cs.drawImage(pdImage, 100, 500, 100, 100);
      }
      doc.save(out);
      return out.toByteArray();
    }
  }

  private byte[] createEncryptedPdf() throws IOException {
    try (PDDocument doc = new PDDocument();
        ByteArrayOutputStream out = new ByteArrayOutputStream()) {
      doc.addPage(new PDPage());
      StandardProtectionPolicy policy =
          new StandardProtectionPolicy("owner-pass", "user-pass", new AccessPermission());
      policy.setEncryptionKeyLength(128);
      doc.protect(policy);
      doc.save(out);
      return out.toByteArray();
    }
  }
}
