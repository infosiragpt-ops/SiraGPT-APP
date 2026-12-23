// Shared by the picker and the local writer. Keep pdf-lib off the initial editor path.
export const PDF_LIMITS = Object.freeze({ pages: 150, bytes: 8 * 1024 * 1024 })
export const PDF_MERGE_LIMITS = Object.freeze({ files: 10, ...PDF_LIMITS })
