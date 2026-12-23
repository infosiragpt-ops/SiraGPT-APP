'use strict';

// Webpack pre-loader, specific to the spreadsheet theme. Keep local font
// declarations and image/font data URIs intact. Do not patch dependencies.
module.exports = function localSpreadsheetFonts(source) {
  return source.replace(/@import\s+url\(\s*(['"])https:\/\/fonts\.googleapis\.com\/css2\?family=Inter:[^'"]*\1\s*\)\s*;/g, '');
};
