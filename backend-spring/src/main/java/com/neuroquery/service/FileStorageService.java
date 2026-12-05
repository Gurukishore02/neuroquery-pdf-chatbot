package com.neuroquery.service;

import com.neuroquery.exception.InvalidUploadException;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.Paths;
import java.util.Locale;
import java.util.UUID;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Service;
import org.springframework.web.multipart.MultipartFile;

/**
 * Validates uploaded PDFs and manages safe local filesystem storage using generated UUID filenames.
 */
@Service
public class FileStorageService {

  private static final byte[] PDF_MAGIC_HEADER = "%PDF-".getBytes(StandardCharsets.US_ASCII);

  private final Path uploadDir;
  private final long maxSizeBytes;

  public FileStorageService(
      @Value("${app.storage.upload-dir:./storage/pdfs}") String uploadDir,
      @Value("${app.upload.max-size-bytes:52428800}") long maxSizeBytes) {
    this.uploadDir = Paths.get(uploadDir).toAbsolutePath().normalize();
    this.maxSizeBytes = maxSizeBytes;
  }

  public String validatePdfUpload(MultipartFile file) {
    if (file == null || file.isEmpty()) {
      throw new InvalidUploadException("Uploaded PDF file is empty.");
    }
    if (file.getSize() > maxSizeBytes) {
      throw new InvalidUploadException(
          "Uploaded PDF exceeds the maximum allowed size of " + maxSizeBytes + " bytes.");
    }

    String displayName = extractSafeDisplayName(file.getOriginalFilename());
    if (!displayName.toLowerCase(Locale.ROOT).endsWith(".pdf")) {
      throw new InvalidUploadException("Invalid file extension. Only .pdf files are allowed.");
    }

    String contentType = file.getContentType();
    if (contentType == null || !contentType.equalsIgnoreCase("application/pdf")) {
      throw new InvalidUploadException(
          "Invalid content type. Expected application/pdf, got: " + contentType);
    }

    return displayName;
  }

  public void validatePdfMagicBytes(byte[] pdfBytes) {
    if (pdfBytes == null || pdfBytes.length < PDF_MAGIC_HEADER.length) {
      throw new InvalidUploadException("Uploaded file is too small to be a valid PDF.");
    }
    for (int i = 0; i < PDF_MAGIC_HEADER.length; i++) {
      if (pdfBytes[i] != PDF_MAGIC_HEADER[i]) {
        throw new InvalidUploadException("Uploaded file content does not match a valid PDF header.");
      }
    }
  }

  public String storePdf(byte[] pdfBytes) {
    try {
      Files.createDirectories(uploadDir);
      String storedFilename = UUID.randomUUID() + ".pdf";
      Path target = resolveSafeStoragePath(storedFilename);
      Files.write(target, pdfBytes);
      return storedFilename;
    } catch (IOException ex) {
      throw new IllegalStateException("Failed to store uploaded PDF file.", ex);
    }
  }

  public byte[] loadPdfBytes(String storagePath) {
    if (storagePath == null || storagePath.isBlank()) {
      return null;
    }
    Path target = resolveSafeStoragePath(storagePath);
    if (!Files.exists(target)) {
      return null;
    }
    try {
      return Files.readAllBytes(target);
    } catch (IOException ex) {
      throw new IllegalStateException("Failed to read stored PDF file: " + storagePath, ex);
    }
  }

  public void deletePdfIfExists(String storagePath) {
    if (storagePath == null || storagePath.isBlank()) {
      return;
    }
    try {
      Path target = resolveSafeStoragePath(storagePath);
      Files.deleteIfExists(target);
    } catch (IOException ex) {
      throw new IllegalStateException("Failed to delete stored PDF file: " + storagePath, ex);
    }
  }

  public String extractSafeDisplayName(String originalFilename) {
    if (originalFilename == null || originalFilename.isBlank()) {
      throw new InvalidUploadException("Uploaded file must have a valid .pdf filename.");
    }
    String normalizedSeparators = originalFilename.replace('\\', '/');
    String leafName = Paths.get(normalizedSeparators).getFileName().toString().trim();
    if (leafName.isBlank()) {
      throw new InvalidUploadException("Uploaded file must have a valid .pdf filename.");
    }
    return leafName;
  }

  private Path resolveSafeStoragePath(String storedFilename) {
    Path resolved = uploadDir.resolve(storedFilename).normalize();
    if (!resolved.startsWith(uploadDir)) {
      throw new InvalidUploadException("Invalid storage path.");
    }
    return resolved;
  }
}
