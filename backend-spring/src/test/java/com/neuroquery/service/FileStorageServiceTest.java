package com.neuroquery.service;

import static org.junit.jupiter.api.Assertions.assertArrayEquals;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNotEquals;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

import com.neuroquery.exception.InvalidUploadException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.springframework.mock.web.MockMultipartFile;

class FileStorageServiceTest {

  @TempDir Path tempDir;

  @Test
  void rejectsEmptyOversizedWrongExtensionAndWrongContentType() {
    FileStorageService storage = new FileStorageService(tempDir.toString(), 100L);

    MockMultipartFile empty =
        new MockMultipartFile("file", "empty.pdf", "application/pdf", new byte[0]);
    assertThrows(InvalidUploadException.class, () -> storage.validatePdfUpload(empty));

    MockMultipartFile tooBig =
        new MockMultipartFile("file", "big.pdf", "application/pdf", new byte[101]);
    assertThrows(InvalidUploadException.class, () -> storage.validatePdfUpload(tooBig));

    MockMultipartFile wrongExt =
        new MockMultipartFile("file", "notes.txt", "application/pdf", "%PDF-1.4".getBytes());
    assertThrows(InvalidUploadException.class, () -> storage.validatePdfUpload(wrongExt));

    MockMultipartFile wrongMime =
        new MockMultipartFile("file", "doc.pdf", "text/plain", "%PDF-1.4".getBytes());
    assertThrows(InvalidUploadException.class, () -> storage.validatePdfUpload(wrongMime));
  }

  @Test
  void rejectsInvalidMagicBytes() {
    FileStorageService storage = new FileStorageService(tempDir.toString(), 1024L);
    assertThrows(
        InvalidUploadException.class,
        () -> storage.validatePdfMagicBytes("NOTPDF".getBytes(StandardCharsets.UTF_8)));
  }

  @Test
  void sanitizesPathTraversalAndStoresWithUniqueFilename() {
    FileStorageService storage = new FileStorageService(tempDir.toString(), 4096L);
    byte[] payload = "%PDF-1.4\n%%EOF".getBytes(StandardCharsets.US_ASCII);
    MockMultipartFile traversal =
        new MockMultipartFile("file", "../../secret/report.pdf", "application/pdf", payload);

    String displayName = storage.validatePdfUpload(traversal);
    assertEquals("report.pdf", displayName);

    String stored1 = storage.storePdf(payload);
    String stored2 = storage.storePdf(payload);
    assertNotEquals(stored1, stored2);
    assertTrue(stored1.endsWith(".pdf"));
    assertTrue(Files.exists(tempDir.resolve(stored1)));

    assertArrayEquals(payload, storage.loadPdfBytes(stored1));

    storage.deletePdfIfExists(stored1);
    assertFalse(Files.exists(tempDir.resolve(stored1)));
    assertNull(storage.loadPdfBytes(stored1));
  }
}
