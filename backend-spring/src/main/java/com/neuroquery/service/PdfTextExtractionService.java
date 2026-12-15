package com.neuroquery.service;

import com.neuroquery.dto.ExtractedPage;
import com.neuroquery.dto.PdfExtractionResult;
import com.neuroquery.exception.PdfProcessingException;
import com.neuroquery.util.TextSanitizer;
import java.io.IOException;
import java.util.ArrayList;
import java.util.List;
import org.apache.pdfbox.Loader;
import org.apache.pdfbox.cos.COSName;
import org.apache.pdfbox.pdmodel.PDDocument;
import org.apache.pdfbox.pdmodel.PDPage;
import org.apache.pdfbox.pdmodel.PDResources;
import org.apache.pdfbox.pdmodel.encryption.InvalidPasswordException;
import org.apache.pdfbox.pdmodel.graphics.PDXObject;
import org.apache.pdfbox.pdmodel.graphics.form.PDFormXObject;
import org.apache.pdfbox.pdmodel.graphics.image.PDImageXObject;
import org.apache.pdfbox.text.PDFTextStripper;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;

/**
 * Extracts text page-by-page using Apache PDFBox while detecting scanned/image-only PDFs requiring OCR.
 */
@Service
public class PdfTextExtractionService {

  private static final int SUMMARY_MAX_CHARS = 500;

  public PdfExtractionResult extract(byte[] pdfBytes) {
    if (pdfBytes == null || pdfBytes.length == 0) {
      throw new PdfProcessingException("PDF byte content is empty.", HttpStatus.BAD_REQUEST);
    }

    try (PDDocument document = Loader.loadPDF(pdfBytes)) {
      int pageCount = document.getNumberOfPages();
      if (pageCount <= 0) {
        throw new PdfProcessingException("PDF document contains no pages.", HttpStatus.BAD_REQUEST);
      }

      PDFTextStripper stripper = new PDFTextStripper();
      stripper.setSortByPosition(true);

      List<ExtractedPage> pages = new ArrayList<>(pageCount);
      StringBuilder combinedText = new StringBuilder();
      boolean hasAnyExtractableText = false;

      for (int pageNumber = 1; pageNumber <= pageCount; pageNumber++) {
        stripper.setStartPage(pageNumber);
        stripper.setEndPage(pageNumber);
        String rawPageText = stripper.getText(document);
        String sanitizedText = TextSanitizer.stripNullCharsOrEmpty(rawPageText);
        String normalizedText = sanitizedText.replaceAll("\\s+", " ").trim();
        boolean hasImages = pageContainsImages(document.getPage(pageNumber - 1));

        if (!normalizedText.isBlank()) {
          hasAnyExtractableText = true;
          if (!combinedText.isEmpty()) {
            combinedText.append(' ');
          }
          combinedText.append(normalizedText);
        }

        pages.add(new ExtractedPage(pageNumber, normalizedText, hasImages));
      }

      if (!hasAnyExtractableText) {
        return new PdfExtractionResult(
            pageCount,
            pages,
            true,
            "OCR required: no extractable text was found in this PDF.");
      }

      String summaryText = combinedText.toString().trim();
      if (summaryText.length() > SUMMARY_MAX_CHARS) {
        summaryText = summaryText.substring(0, SUMMARY_MAX_CHARS);
      }

      return new PdfExtractionResult(pageCount, pages, false, summaryText);
    } catch (InvalidPasswordException ex) {
      throw new PdfProcessingException(
          "Password-protected PDFs are not supported.", HttpStatus.UNPROCESSABLE_CONTENT, ex);
    } catch (IOException ex) {
      throw new PdfProcessingException(
          "Unable to parse PDF file. The document may be corrupted or invalid.",
          HttpStatus.BAD_REQUEST,
          ex);
    }
  }

  private boolean pageContainsImages(PDPage page) {
    if (page == null) {
      return false;
    }
    PDResources resources = page.getResources();
    return resourcesContainImages(resources);
  }

  private boolean resourcesContainImages(PDResources resources) {
    if (resources == null) {
      return false;
    }
    for (COSName name : resources.getXObjectNames()) {
      try {
        PDXObject xObject = resources.getXObject(name);
        if (xObject instanceof PDImageXObject) {
          return true;
        }
        if (xObject instanceof PDFormXObject form && resourcesContainImages(form.getResources())) {
          return true;
        }
      } catch (IOException ignored) {
        // Ignore unreadable nested XObject metadata during heuristic image inspection
      }
    }
    return false;
  }
}
