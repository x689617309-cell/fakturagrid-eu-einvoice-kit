// FakturaGrid v1.0 — EU E-Invoice Batch Validator, Auditor, Excel/DATEV Converter & XML Generator
// Supports: Poland KSeF FA(3)/FA(2), Germany XRechnung (UBL & CII) & ZUGFeRD, France Factur-X (PDF/A-3), EU Peppol BIS 3.0
import { Actor } from 'apify';

// ===== xml.js =====
// Pure JavaScript XML parser + PDF/A-3 embedded XML & ZIP extractor (Zero dependencies)
// Works identically in Browser (100% client-side), Node.js, Cloudflare Workers, Apify, and JSC.

const XML_ENTITIES = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
};

function decodeXmlEntities(str) {
  if (!str || str.indexOf('&') === -1) return str || '';
  return str.replace(/&(#x[0-9a-fA-F]+|#[0-9]+|[a-zA-Z]+);/g, (match, code) => {
    if (code[0] === '#') {
      const num = code[1] === 'x' || code[1] === 'X'
        ? parseInt(code.slice(2), 16)
        : parseInt(code.slice(1), 10);
      return Number.isFinite(num) ? String.fromCodePoint(num) : match;
    }
    return Object.prototype.hasOwnProperty.call(XML_ENTITIES, code)
      ? XML_ENTITIES[code]
      : match;
  });
}

function stripNs(tagName) {
  if (!tagName) return '';
  const idx = tagName.indexOf(':');
  return idx === -1 ? tagName : tagName.slice(idx + 1);
}

function parseXml(xmlString) {
  if (!xmlString || typeof xmlString !== 'string') {
    throw new Error('Empty or invalid XML input');
  }

  // Strip UTF-8 BOM
  let src = xmlString.replace(/^\uFEFF/, '');

  const root = { tag: '#document', localName: '#document', attrs: {}, children: [], text: '' };
  const stack = [root];
  let pos = 0;
  const len = src.length;

  while (pos < len) {
    const lt = src.indexOf('<', pos);
    if (lt === -1) {
      const tail = src.slice(pos);
      if (tail) stack[stack.length - 1].text += decodeXmlEntities(tail);
      break;
    }

    if (lt > pos) {
      const txt = src.slice(pos, lt);
      if (txt) stack[stack.length - 1].text += decodeXmlEntities(txt);
    }

    // Comment <!-- ... -->
    if (src.startsWith('<!--', lt)) {
      const end = src.indexOf('-->', lt + 4);
      if (end === -1) break;
      pos = end + 3;
      continue;
    }

    // CDATA <![CDATA[ ... ]]>
    if (src.startsWith('<![CDATA[', lt)) {
      const end = src.indexOf(']]>', lt + 9);
      if (end === -1) break;
      stack[stack.length - 1].text += src.slice(lt + 9, end);
      pos = end + 3;
      continue;
    }

    // Processing instruction <? ... ?>
    if (src.startsWith('<?', lt)) {
      const end = src.indexOf('?>', lt + 2);
      if (end === -1) break;
      pos = end + 2;
      continue;
    }

    // DOCTYPE <!DOCTYPE ...>
    if (src.startsWith('<!', lt)) {
      const end = src.indexOf('>', lt + 2);
      if (end === -1) break;
      pos = end + 1;
      continue;
    }

    // Closing tag </tag>
    if (src[lt + 1] === '/') {
      const gt = src.indexOf('>', lt + 2);
      if (gt === -1) break;
      const closeName = src.slice(lt + 2, gt).trim();
      const closeLocal = stripNs(closeName);
      for (let i = stack.length - 1; i >= 1; i--) {
        if (stack[i].tag === closeName || stack[i].localName === closeLocal) {
          stack.length = i;
          break;
        }
      }
      pos = gt + 1;
      continue;
    }

    // Opening tag <tag attr="val" ... /?>
    let gt = lt + 1;
    let inQuote = null;
    while (gt < len) {
      const ch = src[gt];
      if (inQuote) {
        if (ch === inQuote) inQuote = null;
      } else if (ch === '"' || ch === "'") {
        inQuote = ch;
      } else if (ch === '>') {
        break;
      }
      gt++;
    }
    if (gt >= len) break;

    let inner = src.slice(lt + 1, gt).trim();
    const selfClosing = inner.endsWith('/');
    if (selfClosing) inner = inner.slice(0, -1).trim();

    const spaceIdx = inner.search(/\s/);
    const tagName = spaceIdx === -1 ? inner : inner.slice(0, spaceIdx);
    const attrStr = spaceIdx === -1 ? '' : inner.slice(spaceIdx + 1);

    const attrs = {};
    if (attrStr) {
      const attrRe = /([^\s=/>]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
      let m;
      while ((m = attrRe.exec(attrStr)) !== null) {
        attrs[m[1]] = decodeXmlEntities(m[2] !== undefined ? m[2] : m[3]);
      }
    }

    const node = {
      tag: tagName,
      localName: stripNs(tagName),
      attrs,
      children: [],
      text: '',
    };

    stack[stack.length - 1].children.push(node);
    if (!selfClosing) {
      stack.push(node);
    }
    pos = gt + 1;
  }

  const rootElement = root.children[0];
  if (!rootElement) {
    throw new Error('No root XML element found');
  }
  return rootElement;
}

function findChild(node, localName) {
  if (!node || !node.children) return null;
  for (let i = 0; i < node.children.length; i++) {
    if (node.children[i].localName === localName) return node.children[i];
  }
  return null;
}

function findChildren(node, localName) {
  if (!node || !node.children) return [];
  return node.children.filter((c) => c.localName === localName);
}

function findByPath(node, pathSegments) {
  let cur = node;
  for (let i = 0; i < pathSegments.length; i++) {
    if (!cur) return null;
    cur = findChild(cur, pathSegments[i]);
  }
  return cur;
}

function findAllDeep(node, localName, out = []) {
  if (!node || !node.children) return out;
  for (let i = 0; i < node.children.length; i++) {
    const child = node.children[i];
    if (child.localName === localName) out.push(child);
    findAllDeep(child, localName, out);
  }
  return out;
}

function getText(node, pathSegments) {
  const target = pathSegments ? findByPath(node, pathSegments) : node;
  if (!target) return '';
  return (target.text || '').trim();
}

function getAttr(node, attrName) {
  if (!node || !node.attrs) return '';
  return node.attrs[attrName] || '';
}

// --- Async binary helpers for PDF/A-3 (Factur-X / ZUGFeRD) & ZIP ---

async function inflateBytes(bytes, format) {
  if (typeof DecompressionStream !== 'undefined') {
    const ds = new DecompressionStream(format);
    const writer = ds.writable.getWriter();
    writer.write(bytes);
    writer.close();
    const reader = ds.readable.getReader();
    const chunks = [];
    let total = 0;
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      chunks.push(value);
      total += value.length;
    }
    const merged = new Uint8Array(total);
    let offset = 0;
    for (const c of chunks) {
      merged.set(c, offset);
      offset += c.length;
    }
    return merged;
  }
  throw new Error('DecompressionStream not available in this runtime');
}

function bytesToLatin1(bytes) {
  let out = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    out += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
  }
  return out;
}

function decodeUtf8(bytes) {
  if (typeof TextDecoder !== 'undefined') {
    return new TextDecoder('utf-8', { fatal: false }).decode(bytes);
  }
  return bytesToLatin1(bytes);
}

const INVOICE_XML_MARKERS = [
  '<Faktura',
  '<Invoice',
  '<ubl:Invoice',
  '<CreditNote',
  '<rsm:CrossIndustryInvoice',
  '<CrossIndustryInvoice',
];

function extractInvoiceXmlSnippet(text) {
  for (const marker of INVOICE_XML_MARKERS) {
    const idx = text.indexOf(marker);
    if (idx !== -1) {
      const xmlDecl = text.lastIndexOf('<?xml', idx);
      const start = xmlDecl !== -1 && idx - xmlDecl < 120 ? xmlDecl : idx;
      const rootTag = marker.slice(1);
      const closeTag = `</${rootTag}>`;
      const endIdx = text.indexOf(closeTag, idx);
      if (endIdx !== -1) {
        return text.slice(start, endIdx + closeTag.length);
      }
      return text.slice(start).trim();
    }
  }
  return null;
}

/**
 * Extracts embedded Factur-X / ZUGFeRD / XRechnung XML from a PDF/A-3 Uint8Array.
 * Supports both plain streams and FlateDecode (zlib) compressed streams.
 */
async function extractXmlFromPdfBytes(pdfBytes) {
  const latin = bytesToLatin1(pdfBytes);

  // 1. Check uncompressed embedded XML directly
  const direct = extractInvoiceXmlSnippet(latin);
  if (direct) return direct;

  // 2. Scan PDF stream ... endstream blocks and attempt FlateDecode decompression
  let searchPos = 0;
  while (true) {
    const streamIdx = latin.indexOf('stream', searchPos);
    if (streamIdx === -1) break;

    let dataStart = streamIdx + 6;
    if (latin[dataStart] === '\r' && latin[dataStart + 1] === '\n') dataStart += 2;
    else if (latin[dataStart] === '\n' || latin[dataStart] === '\r') dataStart += 1;
    else {
      searchPos = streamIdx + 6;
      continue;
    }

    const endStreamIdx = latin.indexOf('endstream', dataStart);
    if (endStreamIdx === -1) break;

    // Trim trailing newline before endstream
    let dataEnd = endStreamIdx;
    while (dataEnd > dataStart && (pdfBytes[dataEnd - 1] === 0x0a || pdfBytes[dataEnd - 1] === 0x0d)) {
      dataEnd--;
    }

    const slice = pdfBytes.subarray(dataStart, dataEnd);
    searchPos = endStreamIdx + 9;

    // Only attempt inflate on zlib-header streams (0x78 ...)
    if (slice.length > 10 && slice[0] === 0x78) {
      try {
        const inflated = await inflateBytes(slice, 'deflate');
        const txt = decodeUtf8(inflated);
        const found = extractInvoiceXmlSnippet(txt);
        if (found) return found;
      } catch (_err) {
        // Non-XML or non-zlib stream, skip silently
      }
    }
  }

  return null;
}

/**
 * Pure-JS ZIP reader supporting Stored (0) and Deflate (8) entries.
 * Returns array of { name: string, bytes: Uint8Array }.
 */
async function extractFilesFromZipBytes(zipBytes) {
  const view = new DataView(zipBytes.buffer, zipBytes.byteOffset, zipBytes.byteLength);
  const files = [];

  // Find End of Central Directory signature 0x06054b50
  let eocdOffset = -1;
  for (let i = zipBytes.length - 22; i >= Math.max(0, zipBytes.length - 65558); i--) {
    if (view.getUint32(i, true) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset === -1) {
    throw new Error('Invalid ZIP archive (EOCD not found)');
  }

  const totalEntries = view.getUint16(eocdOffset + 10, true);
  let cdOffset = view.getUint32(eocdOffset + 16, true);

  for (let i = 0; i < totalEntries; i++) {
    if (view.getUint32(cdOffset, true) !== 0x02014b50) break;
    const compressionMethod = view.getUint16(cdOffset + 10, true);
    const compressedSize = view.getUint32(cdOffset + 20, true);
    const nameLen = view.getUint16(cdOffset + 28, true);
    const extraLen = view.getUint16(cdOffset + 30, true);
    const commentLen = view.getUint16(cdOffset + 32, true);
    const localHeaderOffset = view.getUint32(cdOffset + 42, true);

    const nameBytes = zipBytes.subarray(cdOffset + 46, cdOffset + 46 + nameLen);
    const name = decodeUtf8(nameBytes);
    cdOffset += 46 + nameLen + extraLen + commentLen;

    if (name.endsWith('/') || name.startsWith('__MACOSX/')) continue;

    if (view.getUint32(localHeaderOffset, true) !== 0x04034b50) continue;
    const localNameLen = view.getUint16(localHeaderOffset + 26, true);
    const localExtraLen = view.getUint16(localHeaderOffset + 28, true);
    const dataOffset = localHeaderOffset + 30 + localNameLen + localExtraLen;
    const rawData = zipBytes.subarray(dataOffset, dataOffset + compressedSize);

    let contentBytes;
    if (compressionMethod === 0) {
      contentBytes = rawData;
    } else if (compressionMethod === 8) {
      contentBytes = await inflateBytes(rawData, 'deflate-raw');
    } else {
      continue;
    }

    files.push({ name, bytes: contentBytes });
  }

  return files;
}

// ===== validators.js =====
// Financial, Tax ID, Checksum & Accounting Math Validators for EU E-Invoicing
// Supports Poland (NIP, KSeF FA(3)), Germany (USt-IdNr, Leitweg-ID), France (SIREN/SIRET, TVA),
// EU VAT formats, IBAN ISO 7064 Mod-97-10, line-to-total reconciliation, and batch duplicate detection.

function cleanId(val) {
  return String(val || '').replace(/[\s\-./]/g, '').toUpperCase();
}

/**
 * Validates a 10-digit Polish NIP (with or without leading "PL").
 */
function validatePolishNip(raw) {
  const cleaned = cleanId(raw).replace(/^PL/, '');
  if (!/^\d{10}$/.test(cleaned)) {
    return { valid: false, normalized: cleaned, reason: 'NIP must contain exactly 10 digits' };
  }
  const weights = [6, 5, 7, 2, 3, 4, 5, 6, 7];
  let sum = 0;
  for (let i = 0; i < 9; i++) {
    sum += Number(cleaned[i]) * weights[i];
  }
  const checkDigit = sum % 11;
  const expected = Number(cleaned[9]);
  if (checkDigit === 10 || checkDigit !== expected) {
    return { valid: false, normalized: cleaned, reason: 'Invalid Polish NIP checksum' };
  }
  return { valid: true, normalized: cleaned };
}

/**
 * Validates ISO 13616 IBAN using ISO 7064 Mod-97-10.
 * Automatically normalizes 26-digit Polish NRB numbers by prefixing "PL".
 */
function validateIban(raw) {
  let cleaned = cleanId(raw);
  if (!cleaned) return { valid: false, normalized: '', reason: 'Empty IBAN' };

  // Polish 26-digit domestic bank account (NRB) -> prefix PL
  if (/^\d{26}$/.test(cleaned)) {
    cleaned = 'PL' + cleaned;
  }

  if (!/^[A-Z]{2}\d{2}[A-Z0-9]{11,30}$/.test(cleaned)) {
    return { valid: false, normalized: cleaned, reason: 'Invalid IBAN structure' };
  }

  const rearranged = cleaned.slice(4) + cleaned.slice(0, 4);
  let remainder = 0;
  for (let i = 0; i < rearranged.length; i++) {
    const ch = rearranged[i];
    const code = ch.charCodeAt(0);
    const digits = code >= 65 && code <= 90 ? String(code - 55) : ch;
    for (let j = 0; j < digits.length; j++) {
      remainder = (remainder * 10 + Number(digits[j])) % 97;
    }
  }

  if (remainder !== 1) {
    return { valid: false, normalized: cleaned, reason: 'Invalid IBAN Mod-97 checksum' };
  }
  return { valid: true, normalized: cleaned };
}

/**
 * Validates French SIREN (9 digits) or SIRET (14 digits) via Luhn algorithm.
 */
function validateFrenchSirenOrSiret(raw) {
  const cleaned = cleanId(raw);
  if (!/^\d{9}$/.test(cleaned) && !/^\d{14}$/.test(cleaned)) {
    return { valid: false, normalized: cleaned, reason: 'SIREN/SIRET must be 9 or 14 digits' };
  }
  let sum = 0;
  const len = cleaned.length;
  for (let i = 0; i < len; i++) {
    let digit = Number(cleaned[len - 1 - i]);
    if (i % 2 === 1) {
      digit *= 2;
      if (digit > 9) digit -= 9;
    }
    sum += digit;
  }
  if (sum % 10 !== 0) {
    return { valid: false, normalized: cleaned, reason: 'Invalid French SIREN/SIRET Luhn checksum' };
  }
  return { valid: true, normalized: cleaned };
}

const EU_VAT_REGEX = {
  AT: /^ATU\d{8}$/,
  BE: /^BE[01]\d{9}$/,
  BG: /^BG\d{9,10}$/,
  CZ: /^CZ\d{8,10}$/,
  DE: /^DE\d{9}$/,
  DK: /^DK\d{8}$/,
  EE: /^EE\d{9}$/,
  ES: /^ES[A-Z0-9]\d{7}[A-Z0-9]$/,
  FI: /^FI\d{8}$/,
  FR: /^FR[A-Z0-9]{2}\d{9}$/,
  HU: /^HU\d{8}$/,
  IE: /^IE[A-Z0-9+*]{8,9}$/,
  IT: /^IT\d{11}$/,
  LT: /^LT(\d{9}|\d{12})$/,
  LU: /^LU\d{8}$/,
  LV: /^LV\d{11}$/,
  NL: /^NL\d{9}B\d{2}$/,
  PL: /^PL\d{10}$/,
  PT: /^PT\d{9}$/,
  RO: /^RO\d{2,10}$/,
  SE: /^SE\d{12}$/,
  SI: /^SI\d{8}$/,
  SK: /^SK\d{10}$/,
};

function validateEuVatId(raw, fallbackCountry = '') {
  const cleaned = cleanId(raw);
  if (!cleaned) return { valid: false, normalized: '', reason: 'Missing VAT/Tax ID' };

  if (fallbackCountry === 'PL' && /^\d{10}$/.test(cleaned)) {
    return validatePolishNip(cleaned);
  }

  const prefix = cleaned.slice(0, 2);
  if (prefix === 'PL') {
    return validatePolishNip(cleaned);
  }

  if (Object.prototype.hasOwnProperty.call(EU_VAT_REGEX, prefix)) {
    const ok = EU_VAT_REGEX[prefix].test(cleaned);
    if (!ok) {
      return { valid: false, normalized: cleaned, reason: `Invalid ${prefix} VAT ID format` };
    }
    if (prefix === 'FR') {
      const siren = cleaned.slice(4);
      const sirenCheck = validateFrenchSirenOrSiret(siren);
      if (!sirenCheck.valid) {
        return { valid: false, normalized: cleaned, reason: 'Invalid SIREN inside French VAT ID' };
      }
    }
    return { valid: true, normalized: cleaned };
  }

  return { valid: cleaned.length >= 6, normalized: cleaned };
}

function round2(n) {
  return Math.round((Number(n || 0) + Number.EPSILON) * 100) / 100;
}

/**
 * Full structural, mathematical, and compliance audit for a normalized invoice.
 */
function auditInvoice(inv) {
  const errors = [];
  const warnings = [];

  // 1. Mandatory core fields
  if (!inv.invoiceNumber) {
    errors.push({ code: 'MISSING_INVOICE_NO', field: 'invoiceNumber', message: 'Missing invoice number (BT-1 / P_2)' });
  }
  if (!inv.issueDate || !/^\d{4}-\d{2}-\d{2}$/.test(inv.issueDate)) {
    errors.push({ code: 'INVALID_ISSUE_DATE', field: 'issueDate', message: `Missing or invalid issue date: "${inv.issueDate || ''}"` });
  }
  if (!inv.currency || !/^[A-Z]{3}$/.test(inv.currency)) {
    errors.push({ code: 'INVALID_CURRENCY', field: 'currency', message: `Missing or invalid ISO currency code: "${inv.currency || ''}"` });
  }
  if (!inv.seller.name) {
    errors.push({ code: 'MISSING_SELLER_NAME', field: 'seller.name', message: 'Missing seller legal name' });
  }
  if (!inv.buyer.name) {
    warnings.push({ code: 'MISSING_BUYER_NAME', field: 'buyer.name', message: 'Missing buyer legal name' });
  }

  // 2. Tax ID & Registry checks
  if (!inv.seller.taxId) {
    errors.push({ code: 'MISSING_SELLER_TAX_ID', field: 'seller.taxId', message: 'Missing seller Tax ID / NIP / VAT ID' });
  } else {
    const sellerCountry = inv.seller.country || (inv.format.startsWith('KSEF') ? 'PL' : '');
    const sellerTaxCheck = validateEuVatId(inv.seller.taxId, sellerCountry);
    if (!sellerTaxCheck.valid) {
      errors.push({
        code: 'INVALID_SELLER_TAX_ID',
        field: 'seller.taxId',
        message: `Seller Tax ID "${inv.seller.taxId}": ${sellerTaxCheck.reason}`,
      });
    }
  }

  if (inv.buyer.taxId) {
    const buyerCountry = inv.buyer.country || (inv.format.startsWith('KSEF') ? 'PL' : '');
    const buyerTaxCheck = validateEuVatId(inv.buyer.taxId, buyerCountry);
    if (!buyerTaxCheck.valid) {
      warnings.push({
        code: 'INVALID_BUYER_TAX_ID',
        field: 'buyer.taxId',
        message: `Buyer Tax ID "${inv.buyer.taxId}": ${buyerTaxCheck.reason}`,
      });
    }
  }

  // 3. Format-specific rules
  if (inv.format === 'KSEF_FA2') {
    warnings.push({
      code: 'KSEF_LEGACY_FA2',
      field: 'format',
      message: 'Legacy KSeF FA(2) detected — KSeF 2.0 (2026/2027) requires FA(3) schema (1-0E)',
    });
  }
  if (inv.format === 'KSEF_FA3' && inv.namespace && inv.namespace !== 'http://crd.gov.pl/wzor/2025/06/25/13775/') {
    errors.push({
      code: 'KSEF_FA3_NAMESPACE_MISMATCH',
      field: 'namespace',
      message: `Unexpected FA(3) namespace "${inv.namespace}" (expected http://crd.gov.pl/wzor/2025/06/25/13775/)`,
    });
  }
  if (inv.format === 'XRECHNUNG_UBL' && !inv.buyerReference) {
    warnings.push({
      code: 'XRECHNUNG_MISSING_BUYER_REF',
      field: 'buyerReference',
      message: 'XRechnung normally requires BuyerReference / Leitweg-ID (BT-10)',
    });
  }
  if ((inv.format === 'FACTURX_CII' || inv.seller.country === 'FR') && inv.seller.legalId) {
    const sirenCheck = validateFrenchSirenOrSiret(inv.seller.legalId);
    if (!sirenCheck.valid) {
      errors.push({
        code: 'INVALID_FR_SIREN',
        field: 'seller.legalId',
        message: `Seller SIREN/SIRET "${inv.seller.legalId}": ${sirenCheck.reason}`,
      });
    }
  }

  // 4. IBAN Check
  if (inv.payment.iban) {
    const ibanCheck = validateIban(inv.payment.iban);
    if (!ibanCheck.valid) {
      errors.push({
        code: 'INVALID_IBAN',
        field: 'payment.iban',
        message: `Bank account "${inv.payment.iban}": ${ibanCheck.reason}`,
      });
    }
  }

  // 5. Mathematical reconciliation
  const tolerance = 0.02;
  const expectedGross = round2(inv.totals.netTotal + inv.totals.vatTotal);
  const grossDiff = round2(Math.abs(expectedGross - inv.totals.grossTotal));
  if (grossDiff > tolerance) {
    errors.push({
      code: 'MATH_GROSS_MISMATCH',
      field: 'totals.grossTotal',
      message: `Gross total mismatch: Net (${inv.totals.netTotal.toFixed(2)}) + VAT (${inv.totals.vatTotal.toFixed(2)}) = ${expectedGross.toFixed(2)}, but invoice states ${inv.totals.grossTotal.toFixed(2)} (diff ${grossDiff.toFixed(2)})`,
    });
  }

  if (!inv.lines || inv.lines.length === 0) {
    warnings.push({ code: 'NO_LINE_ITEMS', field: 'lines', message: 'No line items found in invoice XML' });
  } else {
    const sumLinesNet = round2(inv.lines.reduce((acc, l) => acc + Number(l.netAmount || 0), 0));
    const lineDiff = round2(Math.abs(sumLinesNet - inv.totals.netTotal));
    if (lineDiff > tolerance) {
      warnings.push({
        code: 'MATH_LINES_NET_DIFF',
        field: 'lines',
        message: `Sum of line items (${sumLinesNet.toFixed(2)}) differs from header net total (${inv.totals.netTotal.toFixed(2)}) — check header discounts/charges`,
      });
    }
  }

  const status = errors.length > 0 ? 'ERROR' : warnings.length > 0 ? 'WARNING' : 'VALID';
  return { status, errors, warnings, duplicateOf: null };
}

/**
 * Flags duplicate invoices in a batch (same normalized seller taxId + invoice number).
 */
function detectBatchDuplicates(invoices) {
  const seen = new Map();
  for (const inv of invoices) {
    if (!inv.invoiceNumber) continue;
    const key = `${cleanId(inv.seller.taxId || inv.seller.name)}::${cleanId(inv.invoiceNumber)}`;
    if (seen.has(key)) {
      const original = seen.get(key);
      inv.audit.duplicateOf = original.fileName || original.invoiceNumber;
      inv.audit.errors.push({
        code: 'DUPLICATE_INVOICE',
        field: 'invoiceNumber',
        message: `Duplicate invoice detected: matches "${original.fileName || original.invoiceNumber}"`,
      });
      inv.audit.status = 'ERROR';
    } else {
      seen.set(key, inv);
    }
  }
  return invoices;
}

// ===== parsers.js =====
// Universal European E-Invoice Parser (KSeF FA(3)/FA(2), UBL 2.1 XRechnung/Peppol, CII Factur-X/ZUGFeRD)
// Normalizes all supported formats into one canonical accounting schema + runs full audit.


function toNumber(str) {
  if (str === null || str === undefined || str === '') return 0;
  const cleaned = String(str).trim().replace(/\s+/g, '').replace(',', '.');
  const num = Number(cleaned);
  return Number.isFinite(num) ? num : 0;
}

function normalizeDate(raw) {
  if (!raw) return '';
  const s = String(raw).trim();
  if (/^\d{4}-\d{2}-\d{2}/.test(s)) return s.slice(0, 10);
  if (/^\d{8}$/.test(s)) return `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}`;
  return s;
}

function joinAddress(parts) {
  return parts.map((p) => (p || '').trim()).filter(Boolean).join(', ');
}

// --- 1. Poland KSeF FA(3) & FA(2) Parser ---

function parseKsef(root, fileName) {
  const ns = getAttr(root, 'xmlns');
  const wariant = getText(root, ['Naglowek', 'WariantFormularza']);
  const kodSys = getAttr(findByPath(root, ['Naglowek', 'KodFormularza']), 'kodSystemowy');
  const isFa3 = wariant === '3' || kodSys.includes('3') || ns.includes('2025/06/25/13775');

  const p1 = findChild(root, 'Podmiot1');
  const p2 = findChild(root, 'Podmiot2');
  const fa = findChild(root, 'Fa');

  const sellerNip = getText(p1, ['DaneIdentyfikacyjne', 'NIP']);
  const sellerName = getText(p1, ['DaneIdentyfikacyjne', 'Nazwa']);
  const sellerCountry = getText(p1, ['Adres', 'KodKraju']) || 'PL';
  const sellerAddr1 = getText(p1, ['Adres', 'AdresL1']);
  const sellerAddr2 = getText(p1, ['Adres', 'AdresL2']);

  const buyerNip =
    getText(p2, ['DaneIdentyfikacyjne', 'NIP']) ||
    getText(p2, ['DaneIdentyfikacyjne', 'NrVatUE']) ||
    getText(p2, ['DaneIdentyfikacyjne', 'NrID']);
  const buyerName = getText(p2, ['DaneIdentyfikacyjne', 'Nazwa']);
  const buyerCountry = getText(p2, ['Adres', 'KodKraju']) || 'PL';
  const buyerAddr1 = getText(p2, ['Adres', 'AdresL1']);
  const buyerAddr2 = getText(p2, ['Adres', 'AdresL2']);

  const currency = getText(fa, ['KodWaluty']) || 'PLN';
  const issueDate = normalizeDate(getText(fa, ['P_1']));
  const invoiceNumber = getText(fa, ['P_2']);
  const saleDate = normalizeDate(getText(fa, ['P_6']) || getText(fa, ['OkresFa', 'P_6_Do']));
  const invoiceType = getText(fa, ['RodzajFaktury']) || 'VAT';
  const grossTotal = toNumber(getText(fa, ['P_15']));

  // Extract KSeF VAT buckets (P_13_1/P_14_1 = 23%/22%, P_13_2/P_14_2 = 8%/7%, P_13_3/P_14_3 = 5%, etc.)
  const ksefVatBuckets = [
    { netTag: 'P_13_1', vatTag: 'P_14_1', rate: '23', category: 'S' },
    { netTag: 'P_13_2', vatTag: 'P_14_2', rate: '8', category: 'S' },
    { netTag: 'P_13_3', vatTag: 'P_14_3', rate: '5', category: 'S' },
    { netTag: 'P_13_4', vatTag: 'P_14_4', rate: '4', category: 'S' },
    { netTag: 'P_13_5', vatTag: 'P_14_5', rate: '0', category: 'Z' },
    { netTag: 'P_13_6_1', vatTag: null, rate: '0', category: 'Z' },
    { netTag: 'P_13_6_2', vatTag: null, rate: '0 WDT', category: 'K' },
    { netTag: 'P_13_6_3', vatTag: null, rate: '0 EX', category: 'G' },
    { netTag: 'P_13_7', vatTag: null, rate: 'zw', category: 'E' },
    { netTag: 'P_13_8', vatTag: null, rate: 'np I', category: 'O' },
    { netTag: 'P_13_9', vatTag: null, rate: 'np II', category: 'O' },
    { netTag: 'P_13_10', vatTag: null, rate: 'oo', category: 'AE' },
  ];

  const vatBreakdown = [];
  let netTotal = 0;
  let vatTotal = 0;

  for (const b of ksefVatBuckets) {
    const netNode = findChild(fa, b.netTag);
    const vatNode = b.vatTag ? findChild(fa, b.vatTag) : null;
    if (netNode || vatNode) {
      const nVal = toNumber(netNode ? netNode.text : 0);
      const vVal = toNumber(vatNode ? vatNode.text : 0);
      if (nVal !== 0 || vVal !== 0) {
        netTotal = round2(netTotal + nVal);
        vatTotal = round2(vatTotal + vVal);
        vatBreakdown.push({
          rate: b.rate,
          category: b.category,
          taxableAmount: nVal,
          taxAmount: vVal,
        });
      }
    }
  }

  // Extract line items (<FaWiersze><FaWiersz> in FA(3) OR direct <FaWiersz> under <Fa> in FA(2)/FA(3))
  const wierszeContainer = findChild(fa, 'FaWiersze');
  const rawLines = wierszeContainer
    ? findChildren(wierszeContainer, 'FaWiersz')
    : findChildren(fa, 'FaWiersz');

  const lines = rawLines.map((w, idx) => {
    const qty = toNumber(getText(w, ['P_8B'])) || 1;
    const unitPriceNet = toNumber(getText(w, ['P_9A']));
    const netAmount = toNumber(getText(w, ['P_11']));
    const vatRateStr = getText(w, ['P_12']);
    const vatRateNum = /^\d+(\.\d+)?$/.test(vatRateStr) ? Number(vatRateStr) : 0;
    const vatAmount = round2(netAmount * (vatRateNum / 100));
    const grossAmount = toNumber(getText(w, ['P_11A'])) || round2(netAmount + vatAmount);

    return {
      lineNo: getText(w, ['NrWierszaFa']) || String(idx + 1),
      description: getText(w, ['P_7']),
      quantity: qty,
      unit: getText(w, ['P_8A']) || 'szt',
      unitPriceNet,
      netAmount,
      vatRate: vatRateStr,
      vatAmount,
      grossAmount,
    };
  });

  // Fallback netTotal if P_13_* tags were omitted
  if (netTotal === 0 && lines.length > 0) {
    netTotal = round2(lines.reduce((acc, l) => acc + l.netAmount, 0));
    vatTotal = round2(grossTotal - netTotal);
  }

  const dueDate = normalizeDate(
    getText(fa, ['Platnosc', 'TerminPlatnosci', 'Termin']) ||
    getText(fa, ['Platnosc', 'TerminPlatnosci'])
  );
  const iban = getText(fa, ['Platnosc', 'RachunekBankowy', 'NrRB']);
  const paymentMethod = getText(fa, ['Platnosc', 'FormaPlatnosci']);

  const inv = {
    format: isFa3 ? 'KSEF_FA3' : 'KSEF_FA2',
    formatLabel: isFa3 ? 'KSeF FA(3)' : 'KSeF FA(2)',
    standard: 'Poland KSeF',
    namespace: ns,
    fileName,
    invoiceNumber,
    invoiceType,
    issueDate,
    saleDate,
    dueDate,
    currency,
    buyerReference: '',
    ksefNumber: '',
    seller: {
      name: sellerName,
      taxId: sellerNip,
      legalId: '',
      country: sellerCountry,
      street: sellerAddr1,
      city: sellerAddr2,
      postalCode: '',
      fullAddress: joinAddress([sellerAddr1, sellerAddr2, sellerCountry]),
    },
    buyer: {
      name: buyerName,
      taxId: buyerNip,
      legalId: '',
      country: buyerCountry,
      street: buyerAddr1,
      city: buyerAddr2,
      postalCode: '',
      fullAddress: joinAddress([buyerAddr1, buyerAddr2, buyerCountry]),
    },
    payment: {
      iban,
      method: paymentMethod,
      dueDate,
    },
    totals: {
      netTotal,
      vatTotal,
      grossTotal,
      payableAmount: grossTotal,
    },
    vatBreakdown,
    lines,
  };

  inv.audit = auditInvoice(inv);
  return inv;
}

// --- 2. EN 16931 UBL 2.1 Parser (XRechnung UBL, Peppol BIS Billing 3.0) ---

function parseUblParty(partyWrapper) {
  const party = findChild(partyWrapper, 'Party') || partyWrapper;
  const name =
    getText(party, ['PartyLegalEntity', 'RegistrationName']) ||
    getText(party, ['PartyName', 'Name']);
  const taxId =
    getText(party, ['PartyTaxScheme', 'CompanyID']) ||
    getText(party, ['EndpointID']);
  const legalId = getText(party, ['PartyLegalEntity', 'CompanyID']);
  const street = getText(party, ['PostalAddress', 'StreetName']);
  const city = getText(party, ['PostalAddress', 'CityName']);
  const postalCode = getText(party, ['PostalAddress', 'PostalZone']);
  const country = getText(party, ['PostalAddress', 'Country', 'IdentificationCode']);

  return {
    name,
    taxId,
    legalId,
    country,
    street,
    city,
    postalCode,
    fullAddress: joinAddress([street, `${postalCode} ${city}`.trim(), country]),
  };
}

function parseUbl(root, fileName) {
  const ns = getAttr(root, 'xmlns');
  const custId = getText(root, ['CustomizationID']).toLowerCase();
  const profileId = getText(root, ['ProfileID']).toLowerCase();

  let format = 'UBL_EN16931';
  let formatLabel = 'EN 16931 (UBL)';
  if (custId.includes('xrechnung')) {
    format = 'XRECHNUNG_UBL';
    formatLabel = 'XRechnung (UBL)';
  } else if (custId.includes('peppol') || profileId.includes('peppol')) {
    format = 'PEPPOL_BIS3';
    formatLabel = 'Peppol BIS 3.0';
  }

  const isCreditNote = root.localName === 'CreditNote';
  const invoiceNumber = getText(root, ['ID']);
  const issueDate = normalizeDate(getText(root, ['IssueDate']));
  const dueDate = normalizeDate(getText(root, ['DueDate']));
  const saleDate = normalizeDate(getText(root, ['Delivery', 'ActualDeliveryDate']));
  const invoiceType =
    getText(root, ['InvoiceTypeCode']) ||
    getText(root, ['CreditNoteTypeCode']) ||
    (isCreditNote ? '381' : '380');
  const currency = getText(root, ['DocumentCurrencyCode']) || 'EUR';
  const buyerReference = getText(root, ['BuyerReference']);

  const seller = parseUblParty(findChild(root, 'AccountingSupplierParty'));
  const buyer = parseUblParty(findChild(root, 'AccountingCustomerParty'));

  const paymentMeans = findChild(root, 'PaymentMeans');
  const iban = getText(paymentMeans, ['PayeeFinancialAccount', 'ID']);
  const paymentMethod = getText(paymentMeans, ['PaymentMeansCode']);

  const lmt = findChild(root, 'LegalMonetaryTotal');
  const netTotal = toNumber(getText(lmt, ['TaxExclusiveAmount']) || getText(lmt, ['LineExtensionAmount']));
  const grossTotal = toNumber(getText(lmt, ['TaxInclusiveAmount']) || getText(lmt, ['PayableAmount']));
  const payableAmount = toNumber(getText(lmt, ['PayableAmount'])) || grossTotal;

  const taxTotalNode = findChild(root, 'TaxTotal');
  const vatTotal = toNumber(getText(taxTotalNode, ['TaxAmount']));

  const vatBreakdown = findChildren(taxTotalNode, 'TaxSubtotal').map((sub) => ({
    rate: getText(sub, ['TaxCategory', 'Percent']) || '0',
    category: getText(sub, ['TaxCategory', 'ID']) || 'S',
    taxableAmount: toNumber(getText(sub, ['TaxableAmount'])),
    taxAmount: toNumber(getText(sub, ['TaxAmount'])),
  }));

  const lineTag = isCreditNote ? 'CreditNoteLine' : 'InvoiceLine';
  const qtyTag = isCreditNote ? 'CreditedQuantity' : 'InvoicedQuantity';

  const lines = findChildren(root, lineTag).map((line, idx) => {
    const qtyNode = findChild(line, qtyTag);
    const qty = toNumber(qtyNode ? qtyNode.text : 1);
    const unit = getAttr(qtyNode, 'unitCode') || 'EA';
    const netAmount = toNumber(getText(line, ['LineExtensionAmount']));
    const unitPriceNet = toNumber(getText(line, ['Price', 'PriceAmount']));
    const vatRateStr = getText(line, ['Item', 'ClassifiedTaxCategory', 'Percent']) || '0';
    const vatAmount = round2(netAmount * (toNumber(vatRateStr) / 100));
    return {
      lineNo: getText(line, ['ID']) || String(idx + 1),
      description: getText(line, ['Item', 'Name']) || getText(line, ['Item', 'Description']),
      quantity: qty,
      unit,
      unitPriceNet,
      netAmount,
      vatRate: vatRateStr,
      vatAmount,
      grossAmount: round2(netAmount + vatAmount),
    };
  });

  const inv = {
    format,
    formatLabel,
    standard: 'EN 16931 UBL 2.1',
    namespace: ns,
    fileName,
    invoiceNumber,
    invoiceType,
    issueDate,
    saleDate,
    dueDate,
    currency,
    buyerReference,
    ksefNumber: '',
    seller,
    buyer,
    payment: { iban, method: paymentMethod, dueDate },
    totals: { netTotal, vatTotal, grossTotal, payableAmount },
    vatBreakdown,
    lines,
  };

  inv.audit = auditInvoice(inv);
  return inv;
}

// --- 3. EN 16931 UN/CEFACT CII Parser (Factur-X, ZUGFeRD 2.x, XRechnung CII) ---

function parseCiiParty(partyNode) {
  if (!partyNode) {
    return { name: '', taxId: '', legalId: '', country: '', street: '', city: '', postalCode: '', fullAddress: '' };
  }
  const name = getText(partyNode, ['Name']);
  const legalId = getText(partyNode, ['SpecifiedLegalOrganization', 'ID']);
  const taxRegs = findChildren(partyNode, 'SpecifiedTaxRegistration');
  let taxId = '';
  for (const reg of taxRegs) {
    const idNode = findChild(reg, 'ID');
    if (idNode && getAttr(idNode, 'schemeID') === 'VA') {
      taxId = (idNode.text || '').trim();
      break;
    }
    if (idNode && !taxId) taxId = (idNode.text || '').trim();
  }

  const addr = findChild(partyNode, 'PostalTradeAddress');
  const street = getText(addr, ['LineOne']);
  const city = getText(addr, ['CityName']);
  const postalCode = getText(addr, ['PostcodeCode']);
  const country = getText(addr, ['CountryID']);

  return {
    name,
    taxId,
    legalId,
    country,
    street,
    city,
    postalCode,
    fullAddress: joinAddress([street, `${postalCode} ${city}`.trim(), country]),
  };
}

function parseCii(root, fileName) {
  const ns = getAttr(root, 'xmlns:rsm') || getAttr(root, 'xmlns');
  const guideline = getText(root, [
    'ExchangedDocumentContext',
    'GuidelineSpecifiedDocumentContextParameter',
    'ID',
  ]).toLowerCase();

  const doc = findChild(root, 'ExchangedDocument');
  const tx = findChild(root, 'SupplyChainTradeTransaction');
  const agreement = findChild(tx, 'ApplicableHeaderTradeAgreement');
  const settlement = findChild(tx, 'ApplicableHeaderTradeSettlement');

  const seller = parseCiiParty(findChild(agreement, 'SellerTradeParty'));
  const buyer = parseCiiParty(findChild(agreement, 'BuyerTradeParty'));

  let format = 'CII_EN16931';
  let formatLabel = 'EN 16931 (CII)';
  if (guideline.includes('factur-x') || seller.country === 'FR') {
    format = 'FACTURX_CII';
    formatLabel = 'Factur-X (CII)';
  } else if (guideline.includes('xrechnung')) {
    format = 'XRECHNUNG_CII';
    formatLabel = 'XRechnung (CII)';
  } else if (guideline.includes('zugferd') || seller.country === 'DE') {
    format = 'ZUGFERD_CII';
    formatLabel = 'ZUGFeRD (CII)';
  }

  const invoiceNumber = getText(doc, ['ID']);
  const invoiceType = getText(doc, ['TypeCode']) || '380';
  const issueDate = normalizeDate(getText(doc, ['IssueDateTime', 'DateTimeString']));
  const buyerReference = getText(agreement, ['BuyerReference']);
  const currency = getText(settlement, ['InvoiceCurrencyCode']) || 'EUR';

  const dueDate = normalizeDate(
    getText(settlement, ['SpecifiedTradePaymentTerms', 'DueDateDateTime', 'DateTimeString'])
  );
  const paymentMeans = findChild(settlement, 'SpecifiedTradeSettlementPaymentMeans');
  const iban = getText(paymentMeans, ['PayeePartyCreditorFinancialAccount', 'IBANID']);
  const paymentMethod = getText(paymentMeans, ['TypeCode']);

  const sumNode = findChild(settlement, 'SpecifiedTradeSettlementHeaderMonetarySummation');
  const netTotal = toNumber(getText(sumNode, ['TaxBasisTotalAmount']) || getText(sumNode, ['LineTotalAmount']));
  const vatTotal = toNumber(getText(sumNode, ['TaxTotalAmount']));
  const grossTotal = toNumber(getText(sumNode, ['GrandTotalAmount']) || getText(sumNode, ['DuePayableAmount']));
  const payableAmount = toNumber(getText(sumNode, ['DuePayableAmount'])) || grossTotal;

  const vatBreakdown = findChildren(settlement, 'ApplicableTradeTax').map((tax) => ({
    rate: getText(tax, ['RateApplicablePercent']) || '0',
    category: getText(tax, ['CategoryCode']) || 'S',
    taxableAmount: toNumber(getText(tax, ['BasisAmount'])),
    taxAmount: toNumber(getText(tax, ['CalculatedAmount'])),
  }));

  const lines = findChildren(tx, 'IncludedSupplyChainTradeLineItem').map((item, idx) => {
    const qtyNode = findByPath(item, ['SpecifiedLineTradeDelivery', 'BilledQuantity']);
    const qty = toNumber(qtyNode ? qtyNode.text : 1);
    const unit = getAttr(qtyNode, 'unitCode') || 'EA';
    const unitPriceNet = toNumber(
      getText(item, ['SpecifiedLineTradeAgreement', 'NetPriceProductTradePrice', 'ChargeAmount'])
    );
    const netAmount = toNumber(
      getText(item, ['SpecifiedLineTradeSettlement', 'SpecifiedTradeSettlementLineMonetarySummation', 'LineTotalAmount'])
    );
    const vatRateStr =
      getText(item, ['SpecifiedLineTradeSettlement', 'ApplicableTradeTax', 'RateApplicablePercent']) || '0';
    const vatAmount = round2(netAmount * (toNumber(vatRateStr) / 100));

    return {
      lineNo: getText(item, ['AssociatedDocumentLineDocument', 'LineID']) || String(idx + 1),
      description: getText(item, ['SpecifiedTradeProduct', 'Name']),
      quantity: qty,
      unit,
      unitPriceNet,
      netAmount,
      vatRate: vatRateStr,
      vatAmount,
      grossAmount: round2(netAmount + vatAmount),
    };
  });

  const inv = {
    format,
    formatLabel,
    standard: 'EN 16931 CII',
    namespace: ns,
    fileName,
    invoiceNumber,
    invoiceType,
    issueDate,
    saleDate: '',
    dueDate,
    currency,
    buyerReference,
    ksefNumber: '',
    seller,
    buyer,
    payment: { iban, method: paymentMethod, dueDate },
    totals: { netTotal, vatTotal, grossTotal, payableAmount },
    vatBreakdown,
    lines,
  };

  inv.audit = auditInvoice(inv);
  return inv;
}

/**
 * Parses an e-invoice XML string into a normalized & audited invoice object.
 */
function parseEInvoiceXml(xmlString, fileName = 'invoice.xml') {
  const root = parseXml(xmlString);
  const tag = root.localName;

  if (tag === 'Faktura') {
    return parseKsef(root, fileName);
  }
  if (tag === 'Invoice' || tag === 'CreditNote') {
    return parseUbl(root, fileName);
  }
  if (tag === 'CrossIndustryInvoice') {
    return parseCii(root, fileName);
  }

  // Fallback: check nested elements in case wrapped in an envelope (e.g., SBDH / Peppol envelope)
  const nestedInvoice =
    findAllDeep(root, 'Faktura')[0] ||
    findAllDeep(root, 'Invoice')[0] ||
    findAllDeep(root, 'CreditNote')[0] ||
    findAllDeep(root, 'CrossIndustryInvoice')[0];

  if (nestedInvoice) {
    if (nestedInvoice.localName === 'Faktura') return parseKsef(nestedInvoice, fileName);
    if (nestedInvoice.localName === 'CrossIndustryInvoice') return parseCii(nestedInvoice, fileName);
    return parseUbl(nestedInvoice, fileName);
  }

  throw new Error(`Unsupported XML root element: <${root.tag}>. Supported: KSeF FA(3)/FA(2), UBL 2.1 (XRechnung/Peppol), UN/CEFACT CII (Factur-X/ZUGFeRD).`);
}

/**
 * Parses either raw XML bytes or a hybrid PDF/A-3 (Factur-X / ZUGFeRD) file.
 */
async function parseEInvoiceFileBytes(bytes, fileName = 'invoice.xml') {
  const lower = fileName.toLowerCase();
  if (lower.endsWith('.pdf') || (bytes.length > 4 && bytes[0] === 0x25 && bytes[1] === 0x50 && bytes[2] === 0x44 && bytes[3] === 0x46)) {
    const xmlStr = await extractXmlFromPdfBytes(bytes);
    if (!xmlStr) {
      throw new Error(`No embedded Factur-X / ZUGFeRD / XRechnung XML found inside PDF "${fileName}".`);
    }
    return parseEInvoiceXml(xmlStr, fileName);
  }

  const xmlStr = typeof TextDecoder !== 'undefined'
    ? new TextDecoder('utf-8').decode(bytes)
    : String.fromCharCode.apply(null, bytes);
  return parseEInvoiceXml(xmlStr, fileName);
}

// ===== exporters.js =====
// Zero-dependency Exporters for FakturaGrid:
// 1. Authentic multi-sheet OOXML Excel (.xlsx) workbook generator (4 sheets: Invoices, Line_Items, VAT_Summary, Audit_Issues)
// 2. Pure-JS ZIP archive builder (CRC-32 + Stored ZIP) for .xlsx and Batch Printable Invoice Packs
// 3. UTF-8 BOM European (;) and Standard (,) CSV exporters
// 4. Clean printable A4 Invoice HTML renderer


// --- Pure-JS UTF-8 Encoder & CRC-32 + Stored ZIP Writer ---

function encodeUtf8(str) {
  if (typeof TextEncoder !== 'undefined') {
    return new TextEncoder().encode(str);
  }
  const out = [];
  for (let i = 0; i < str.length; i++) {
    let c = str.charCodeAt(i);
    if (c < 0x80) {
      out.push(c);
    } else if (c < 0x800) {
      out.push(0xc0 | (c >> 6), 0x80 | (c & 0x3f));
    } else if (c >= 0xd800 && c <= 0xdbff && i + 1 < str.length) {
      const c2 = str.charCodeAt(++i);
      const cp = 0x10000 + (((c & 0x3ff) << 10) | (c2 & 0x3ff));
      out.push(
        0xf0 | (cp >> 18),
        0x80 | ((cp >> 12) & 0x3f),
        0x80 | ((cp >> 6) & 0x3f),
        0x80 | (cp & 0x3f)
      );
    } else {
      out.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 0x3f), 0x80 | (c & 0x3f));
    }
  }
  return new Uint8Array(out);
}

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(bytes) {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    crc = CRC_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

/**
 * Builds a valid ZIP archive (Uint8Array) from an array of { name: string, data: string | Uint8Array }.
 */
function buildZipArchive(entries) {
  const localParts = [];
  const centralParts = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBytes = encodeUtf8(entry.name);
    const dataBytes = typeof entry.data === 'string' ? encodeUtf8(entry.data) : entry.data;
    const checksum = crc32(dataBytes);
    const size = dataBytes.length;

    // Local File Header (30 bytes + name)
    const lh = new Uint8Array(30 + nameBytes.length);
    const lv = new DataView(lh.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true); // version needed
    lv.setUint16(6, 0x0800, true); // UTF-8 filename flag
    lv.setUint16(8, 0, true); // stored (no compression)
    lv.setUint16(10, 0, true);
    lv.setUint16(12, 0x5821, true); // valid DOS date
    lv.setUint32(14, checksum, true);
    lv.setUint32(18, size, true);
    lv.setUint32(22, size, true);
    lv.setUint16(26, nameBytes.length, true);
    lv.setUint16(28, 0, true);
    lh.set(nameBytes, 30);

    localParts.push(lh, dataBytes);

    // Central Directory Header (46 bytes + name)
    const ch = new Uint8Array(46 + nameBytes.length);
    const cv = new DataView(ch.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint16(8, 0x0800, true);
    cv.setUint16(10, 0, true);
    cv.setUint16(12, 0, true);
    cv.setUint16(14, 0x5821, true);
    cv.setUint32(16, checksum, true);
    cv.setUint32(20, size, true);
    cv.setUint32(24, size, true);
    cv.setUint16(28, nameBytes.length, true);
    cv.setUint16(30, 0, true);
    cv.setUint16(32, 0, true);
    cv.setUint16(34, 0, true);
    cv.setUint16(36, 0, true);
    cv.setUint32(38, 0, true);
    cv.setUint32(42, offset, true);
    ch.set(nameBytes, 46);

    centralParts.push(ch);
    offset += lh.length + dataBytes.length;
  }

  const cdStart = offset;
  let cdSize = 0;
  for (const part of centralParts) cdSize += part.length;

  // End of Central Directory (22 bytes)
  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(4, 0, true);
  ev.setUint16(6, 0, true);
  ev.setUint16(8, entries.length, true);
  ev.setUint16(10, entries.length, true);
  ev.setUint32(12, cdSize, true);
  ev.setUint32(16, cdStart, true);
  ev.setUint16(20, 0, true);

  const totalSize = cdStart + cdSize + eocd.length;
  const out = new Uint8Array(totalSize);
  let pos = 0;
  for (const p of localParts) {
    out.set(p, pos);
    pos += p.length;
  }
  for (const p of centralParts) {
    out.set(p, pos);
    pos += p.length;
  }
  out.set(eocd, pos);
  return out;
}

// --- XML Escape + OOXML Worksheet Builder (.xlsx) ---

function escapeXml(val) {
  return String(val === null || val === undefined ? '' : val)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function colLetter(colIdx) {
  let s = '';
  let n = colIdx + 1;
  while (n > 0) {
    const rem = (n - 1) % 26;
    s = String.fromCharCode(65 + rem) + s;
    n = Math.floor((n - 1) / 26);
  }
  return s;
}

function buildWorksheetXml(headers, rows) {
  const allRows = [headers, ...rows];
  const xmlRows = allRows.map((row, rIdx) => {
    const rowNum = rIdx + 1;
    const isHeader = rIdx === 0;
    const cells = row.map((val, cIdx) => {
      const ref = `${colLetter(cIdx)}${rowNum}`;
      const style = isHeader ? ' s="1"' : (typeof val === 'number' ? ' s="2"' : '');
      if (typeof val === 'number' && Number.isFinite(val)) {
        return `<c r="${ref}"${style}><v>${val}</v></c>`;
      }
      return `<c r="${ref}" t="inlineStr"${style}><is><t>${escapeXml(val)}</t></is></c>`;
    }).join('');
    return `<row r="${rowNum}">${cells}</row>`;
  }).join('');

  // Auto-width hint
  const colWidths = headers.map((h, i) => {
    let maxLen = String(h).length;
    for (const r of rows) {
      const v = r[i];
      const len = v === null || v === undefined ? 0 : String(v).length;
      if (len > maxLen) maxLen = len;
    }
    const width = Math.min(48, Math.max(12, maxLen + 3));
    return `<col min="${i + 1}" max="${i + 1}" width="${width}" customWidth="1"/>`;
  }).join('');

  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
<cols>${colWidths}</cols>
<sheetData>${xmlRows}</sheetData>
</worksheet>`;
}

/**
 * Generates a 100% valid multi-sheet Excel .xlsx workbook (Uint8Array) with 4 sheets:
 * 1. Invoices (Master Ledger)
 * 2. Line_Items (All Line Items)
 * 3. VAT_Summary (Totals grouped by Currency + VAT Rate)
 * 4. Audit_Issues (All Validation Errors, Warnings & Duplicates)
 */
function buildMasterXlsx(invoices) {
  // Sheet 1: Invoices
  const invHeaders = [
    'Status', 'Format', 'File', 'Invoice Number', 'Issue Date', 'Due Date', 'Currency',
    'Seller Name', 'Seller Tax ID', 'Seller Country',
    'Buyer Name', 'Buyer Tax ID', 'Buyer Country',
    'Net Total', 'VAT Total', 'Gross Total',
    'IBAN', 'Buyer Ref / Leitweg-ID', 'Errors Count', 'Warnings Count', 'Duplicate Of',
  ];
  const invRows = invoices.map((inv) => [
    inv.audit.status,
    inv.formatLabel,
    inv.fileName,
    inv.invoiceNumber,
    inv.issueDate,
    inv.dueDate,
    inv.currency,
    inv.seller.name,
    inv.seller.taxId,
    inv.seller.country,
    inv.buyer.name,
    inv.buyer.taxId,
    inv.buyer.country,
    round2(inv.totals.netTotal),
    round2(inv.totals.vatTotal),
    round2(inv.totals.grossTotal),
    inv.payment.iban,
    inv.buyerReference,
    inv.audit.errors.length,
    inv.audit.warnings.length,
    inv.audit.duplicateOf || '',
  ]);

  // Sheet 2: Line Items
  const lineHeaders = [
    'Invoice Number', 'Issue Date', 'Seller Name', 'Seller Tax ID', 'Currency',
    'Line #', 'Description', 'Qty', 'Unit', 'Unit Price Net', 'Line Net', 'VAT Rate %', 'Line VAT', 'Line Gross',
  ];
  const lineRows = [];
  for (const inv of invoices) {
    for (const l of inv.lines) {
      lineRows.push([
        inv.invoiceNumber,
        inv.issueDate,
        inv.seller.name,
        inv.seller.taxId,
        inv.currency,
        l.lineNo,
        l.description,
        l.quantity,
        l.unit,
        round2(l.unitPriceNet),
        round2(l.netAmount),
        l.vatRate,
        round2(l.vatAmount),
        round2(l.grossAmount),
      ]);
    }
  }

  // Sheet 3: VAT Summary (grouped by Currency + Rate)
  const vatMap = new Map();
  for (const inv of invoices) {
    const entries = inv.vatBreakdown.length > 0
      ? inv.vatBreakdown
      : [{ rate: 'TOTAL', category: '-', taxableAmount: inv.totals.netTotal, taxAmount: inv.totals.vatTotal }];
    for (const vb of entries) {
      const key = `${inv.currency}::${vb.rate}::${vb.category}`;
      if (!vatMap.has(key)) {
        vatMap.set(key, { currency: inv.currency, rate: vb.rate, category: vb.category, count: 0, net: 0, vat: 0 });
      }
      const agg = vatMap.get(key);
      agg.count += 1;
      agg.net = round2(agg.net + vb.taxableAmount);
      agg.vat = round2(agg.vat + vb.taxAmount);
    }
  }
  const vatHeaders = ['Currency', 'VAT Rate', 'Category', 'Entries', 'Taxable Net Total', 'VAT Total', 'Gross Total'];
  const vatRows = Array.from(vatMap.values()).map((v) => [
    v.currency, v.rate, v.category, v.count, v.net, v.vat, round2(v.net + v.vat),
  ]);

  // Sheet 4: Audit Issues
  const auditHeaders = ['Severity', 'File', 'Invoice Number', 'Code', 'Field', 'Message'];
  const auditRows = [];
  for (const inv of invoices) {
    for (const err of inv.audit.errors) {
      auditRows.push(['ERROR', inv.fileName, inv.invoiceNumber, err.code, err.field, err.message]);
    }
    for (const warn of inv.audit.warnings) {
      auditRows.push(['WARNING', inv.fileName, inv.invoiceNumber, warn.code, warn.field, warn.message]);
    }
  }
  if (auditRows.length === 0) {
    auditRows.push(['OK', '-', '-', 'ALL_CLEAN', '-', 'All invoices passed structural, checksum, math, and duplicate checks.']);
  }

  const contentTypes = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
  <Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>
  <Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
  <Override PartName="/xl/worksheets/sheet2.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
  <Override PartName="/xl/worksheets/sheet3.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
  <Override PartName="/xl/worksheets/sheet4.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
</Types>`;

  const rootRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>
</Relationships>`;

  const workbook = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <sheets>
    <sheet name="Invoices" sheetId="1" r:id="rId1"/>
    <sheet name="Line_Items" sheetId="2" r:id="rId2"/>
    <sheet name="VAT_Summary" sheetId="3" r:id="rId3"/>
    <sheet name="Audit_Issues" sheetId="4" r:id="rId4"/>
  </sheets>
</workbook>`;

  const workbookRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet2.xml"/>
  <Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet3.xml"/>
  <Relationship Id="rId4" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet4.xml"/>
  <Relationship Id="rId5" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
</Relationships>`;

  const styles = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <fonts count="2">
    <font><sz val="11"/><name val="Calibri"/></font>
    <font><b/><sz val="11"/><color rgb="FFFFFFFF"/><name val="Calibri"/></font>
  </fonts>
  <fills count="3">
    <fill><patternFill patternType="none"/></fill>
    <fill><patternFill patternType="gray125"/></fill>
    <fill><patternFill patternType="solid"><fgColor rgb="FF0F172A"/></patternFill></fill>
  </fills>
  <borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>
  <cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
  <cellXfs count="3">
    <xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>
    <xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1"/>
    <xf numFmtId="4" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>
  </cellXfs>
</styleSheet>`;

  return buildZipArchive([
    { name: '[Content_Types].xml', data: contentTypes },
    { name: '_rels/.rels', data: rootRels },
    { name: 'xl/workbook.xml', data: workbook },
    { name: 'xl/_rels/workbook.xml.rels', data: workbookRels },
    { name: 'xl/styles.xml', data: styles },
    { name: 'xl/worksheets/sheet1.xml', data: buildWorksheetXml(invHeaders, invRows) },
    { name: 'xl/worksheets/sheet2.xml', data: buildWorksheetXml(lineHeaders, lineRows) },
    { name: 'xl/worksheets/sheet3.xml', data: buildWorksheetXml(vatHeaders, vatRows) },
    { name: 'xl/worksheets/sheet4.xml', data: buildWorksheetXml(auditHeaders, auditRows) },
  ]);
}

// --- CSV Exporters (UTF-8 BOM for clean European Excel import) ---

function escapeCsvCell(val, delimiter) {
  const s = String(val === null || val === undefined ? '' : val);
  if (s.includes(delimiter) || s.includes('"') || s.includes('\n') || s.includes('\r')) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

function buildInvoicesCsv(invoices, delimiter = ';') {
  const headers = [
    'Status', 'Format', 'InvoiceNumber', 'IssueDate', 'DueDate', 'Currency',
    'SellerName', 'SellerTaxID', 'BuyerName', 'BuyerTaxID',
    'NetTotal', 'VatTotal', 'GrossTotal', 'IBAN', 'BuyerReference', 'Errors',
  ];
  const lines = [headers.map((h) => escapeCsvCell(h, delimiter)).join(delimiter)];
  for (const inv of invoices) {
    const row = [
      inv.audit.status,
      inv.formatLabel,
      inv.invoiceNumber,
      inv.issueDate,
      inv.dueDate,
      inv.currency,
      inv.seller.name,
      inv.seller.taxId,
      inv.buyer.name,
      inv.buyer.taxId,
      inv.totals.netTotal.toFixed(2),
      inv.totals.vatTotal.toFixed(2),
      inv.totals.grossTotal.toFixed(2),
      inv.payment.iban,
      inv.buyerReference,
      inv.audit.errors.map((e) => e.code).join('|'),
    ];
    lines.push(row.map((v) => escapeCsvCell(v, delimiter)).join(delimiter));
  }
  return '\uFEFF' + lines.join('\r\n');
}

/**
 * Generates a DATEV-compatible Buchungsstapel-style CSV (semicolon-delimited, German decimal commas)
 * ready for quick accountant review & import workflows in Germany/Austria/EU.
 */
function buildDatevCsv(invoices) {
  const fmtDeNum = (n) => Number(n || 0).toFixed(2).replace('.', ',');
  const fmtDeDate = (iso) => {
    if (!iso || iso.length < 10) return '';
    return `${iso.slice(8, 10)}${iso.slice(5, 7)}`; // DDMM per DATEV Belegdatum convention
  };
  const headers = [
    'Umsatz (ohne Soll/Haben-Kz)',
    'Soll/Haben-Kennzeichen',
    'WKZ Umsatz',
    'Belegdatum',
    'Belegfeld 1',
    'Buchungstext',
    'Geschaeftspartner-Name',
    'USt-IdNr',
    'Netto',
    'MwSt',
    'IBAN',
    'Audit-Status',
  ];
  const rows = [headers.map((h) => escapeCsvCell(h, ';')).join(';')];
  for (const inv of invoices) {
    const row = [
      fmtDeNum(inv.totals.grossTotal),
      'S',
      inv.currency || 'EUR',
      fmtDeDate(inv.issueDate),
      inv.invoiceNumber,
      `${inv.formatLabel} ${inv.seller.name}`.slice(0, 60),
      inv.seller.name,
      inv.seller.taxId,
      fmtDeNum(inv.totals.netTotal),
      fmtDeNum(inv.totals.vatTotal),
      inv.payment.iban,
      inv.audit.status,
    ];
    rows.push(row.map((v) => escapeCsvCell(v, ';')).join(';'));
  }
  return '\uFEFF' + rows.join('\r\n');
}

function formatInvoiceFilename(inv, pattern = '{date}_{sellerTaxId}_{invoiceNo}') {
  const safe = (s) => String(s || 'NA').replace(/[^a-zA-Z0-9_-]+/g, '-').replace(/^-+|-+$/g, '') || 'NA';
  return pattern
    .replace('{date}', safe(inv.issueDate))
    .replace('{sellerTaxId}', safe(inv.seller.taxId))
    .replace('{invoiceNo}', safe(inv.invoiceNumber))
    .replace('{format}', safe(inv.format));
}

function renderPrintableInvoiceHtml(inv) {
  const e = escapeXml;
  const lineRows = inv.lines.map((l) => `
    <tr>
      <td>${e(l.lineNo)}</td>
      <td>${e(l.description)}</td>
      <td class="num">${l.quantity} ${e(l.unit)}</td>
      <td class="num">${l.unitPriceNet.toFixed(2)}</td>
      <td class="num">${l.netAmount.toFixed(2)}</td>
      <td class="num">${e(l.vatRate)}%</td>
      <td class="num">${l.grossAmount.toFixed(2)}</td>
    </tr>`).join('');

  const vatRows = inv.vatBreakdown.map((v) => `
    <tr>
      <td>${e(v.rate)}% (${e(v.category)})</td>
      <td class="num">${v.taxableAmount.toFixed(2)} ${e(inv.currency)}</td>
      <td class="num">${v.taxAmount.toFixed(2)} ${e(inv.currency)}</td>
      <td class="num">${round2(v.taxableAmount + v.taxAmount).toFixed(2)} ${e(inv.currency)}</td>
    </tr>`).join('');

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8" />
<title>${e(inv.invoiceNumber)} — ${e(inv.formatLabel)}</title>
<style>
  body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; color: #0f172a; margin: 0; padding: 32px; background: #fff; font-size: 13px; }
  .sheet { max-width: 820px; margin: 0 auto; }
  .top { display: flex; justify-content: space-between; border-bottom: 2px solid #0f172a; padding-bottom: 16px; margin-bottom: 24px; }
  .badge { display: inline-block; background: #e2e8f0; color: #0f172a; padding: 3px 8px; border-radius: 4px; font-weight: 700; font-size: 11px; }
  .parties { display: grid; grid-template-columns: 1fr 1fr; gap: 24px; margin-bottom: 24px; }
  .box { border: 1px solid #cbd5e1; border-radius: 6px; padding: 12px 14px; }
  .box h4 { margin: 0 0 6px; font-size: 11px; text-transform: uppercase; letter-spacing: 0.05em; color: #475569; }
  table { width: 100%; border-collapse: collapse; margin-bottom: 20px; }
  th, td { border-bottom: 1px solid #e2e8f0; padding: 8px 6px; text-align: left; }
  th { background: #f8fafc; font-size: 11px; text-transform: uppercase; color: #475569; }
  .num { text-align: right; font-variant-numeric: tabular-nums; }
  .totals { max-width: 320px; margin-left: auto; border: 1px solid #cbd5e1; border-radius: 6px; padding: 12px 16px; }
  .totals div { display: flex; justify-content: space-between; margin: 5px 0; }
  .totals .grand { font-size: 16px; font-weight: 700; border-top: 2px solid #0f172a; padding-top: 8px; margin-top: 8px; }
  .foot { margin-top: 28px; font-size: 11px; color: #64748b; border-top: 1px solid #e2e8f0; padding-top: 10px; }
  @media print { body { padding: 12px; } }
</style>
</head>
<body>
<div class="sheet">
  <div class="top">
    <div>
      <span class="badge">${e(inv.formatLabel)}</span>
      <h1 style="margin:8px 0 4px;font-size:22px;">Invoice ${e(inv.invoiceNumber)}</h1>
      <div>Type: ${e(inv.invoiceType)} | File: ${e(inv.fileName)}</div>
    </div>
    <div style="text-align:right;">
      <div><strong>Issue Date:</strong> ${e(inv.issueDate)}</div>
      ${inv.saleDate ? `<div><strong>Delivery Date:</strong> ${e(inv.saleDate)}</div>` : ''}
      ${inv.dueDate ? `<div><strong>Due Date:</strong> ${e(inv.dueDate)}</div>` : ''}
      ${inv.buyerReference ? `<div><strong>Buyer Ref / Leitweg-ID:</strong> ${e(inv.buyerReference)}</div>` : ''}
    </div>
  </div>

  <div class="parties">
    <div class="box">
      <h4>Seller / Sprzedawca / Verkäufer</h4>
      <div><strong>${e(inv.seller.name)}</strong></div>
      <div>Tax ID: ${e(inv.seller.taxId)}</div>
      ${inv.seller.legalId ? `<div>Registry ID: ${e(inv.seller.legalId)}</div>` : ''}
      <div>${e(inv.seller.fullAddress)}</div>
    </div>
    <div class="box">
      <h4>Buyer / Nabywca / Käufer</h4>
      <div><strong>${e(inv.buyer.name)}</strong></div>
      <div>Tax ID: ${e(inv.buyer.taxId)}</div>
      ${inv.buyer.legalId ? `<div>Registry ID: ${e(inv.buyer.legalId)}</div>` : ''}
      <div>${e(inv.buyer.fullAddress)}</div>
    </div>
  </div>

  <table>
    <thead>
      <tr>
        <th>#</th>
        <th>Description</th>
        <th class="num">Qty</th>
        <th class="num">Unit Net</th>
        <th class="num">Net</th>
        <th class="num">VAT</th>
        <th class="num">Gross</th>
      </tr>
    </thead>
    <tbody>${lineRows}</tbody>
  </table>

  ${vatRows ? `<table><thead><tr><th>VAT Rate</th><th class="num">Net Base</th><th class="num">VAT Amount</th><th class="num">Gross</th></tr></thead><tbody>${vatRows}</tbody></table>` : ''}

  <div class="totals">
    <div><span>Net Total:</span><span>${inv.totals.netTotal.toFixed(2)} ${e(inv.currency)}</span></div>
    <div><span>VAT Total:</span><span>${inv.totals.vatTotal.toFixed(2)} ${e(inv.currency)}</span></div>
    <div class="grand"><span>Grand Total:</span><span>${inv.totals.grossTotal.toFixed(2)} ${e(inv.currency)}</span></div>
    ${inv.payment.iban ? `<div style="margin-top:10px;font-size:11px;"><span>IBAN:</span><span>${e(inv.payment.iban)}</span></div>` : ''}
  </div>

  <div class="foot">
    Rendered locally by FakturaGrid (${e(inv.standard)}) — Audit status: <strong>${e(inv.audit.status)}</strong> (${inv.audit.errors.length} errors, ${inv.audit.warnings.length} warnings).
  </div>
</div>
</body>
</html>`;
}

// ===== generators.js =====
// Deterministic European E-Invoice XML Generator (Zero Dependencies)
// Generates schema-structured XML for:
//   - Poland KSeF FA(3) (1-0E, xmlns="http://crd.gov.pl/wzor/2025/06/25/13775/")
//   - Germany XRechnung 3.0 (UBL 2.1)
//   - EU Peppol BIS Billing 3.0 (UBL 2.1)
// Also parses bulk CSV sheets into invoice payloads for batch XML generation.


function esc(val) {
  return String(val === null || val === undefined ? '' : val)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function fmt2(n) {
  return round2(Number(n || 0)).toFixed(2);
}

function normalizePayload(raw) {
  const lines = (raw.lines && raw.lines.length > 0 ? raw.lines : [
    {
      description: raw.description || 'Service / Product',
      quantity: Number(raw.quantity || 1),
      unit: raw.unit || 'szt',
      unitPriceNet: Number(raw.unitPriceNet || 0),
      vatRate: String(raw.vatRate !== undefined ? raw.vatRate : '23'),
    },
  ]).map((l, idx) => {
    const qty = Number(l.quantity || 1);
    const unitPriceNet = round2(Number(l.unitPriceNet || 0));
    const netAmount = l.netAmount !== undefined && l.netAmount !== ''
      ? round2(Number(l.netAmount))
      : round2(qty * unitPriceNet);
    const vatRateStr = String(l.vatRate !== undefined ? l.vatRate : '23').trim();
    const vatPct = /^\d+(\.\d+)?$/.test(vatRateStr) ? Number(vatRateStr) : 0;
    const vatAmount = round2(netAmount * (vatPct / 100));
    return {
      lineNo: idx + 1,
      description: String(l.description || `Item ${idx + 1}`).trim(),
      quantity: qty,
      unit: String(l.unit || 'EA').trim(),
      unitPriceNet,
      netAmount,
      vatRate: vatRateStr,
      vatPct,
      vatAmount,
      grossAmount: round2(netAmount + vatAmount),
    };
  });

  // Group VAT breakdown by rate
  const vatGroups = new Map();
  let netTotal = 0;
  let vatTotal = 0;
  for (const l of lines) {
    netTotal = round2(netTotal + l.netAmount);
    vatTotal = round2(vatTotal + l.vatAmount);
    const key = l.vatRate;
    if (!vatGroups.has(key)) {
      vatGroups.set(key, { rate: key, pct: l.vatPct, net: 0, vat: 0 });
    }
    const g = vatGroups.get(key);
    g.net = round2(g.net + l.netAmount);
    g.vat = round2(g.vat + l.vatAmount);
  }
  const grossTotal = round2(netTotal + vatTotal);

  const today = new Date().toISOString().slice(0, 10);
  return {
    targetFormat: raw.targetFormat || 'KSEF_FA3',
    invoiceNumber: String(raw.invoiceNumber || 'FV/2027/01/0001').trim(),
    issueDate: String(raw.issueDate || today).trim(),
    saleDate: String(raw.saleDate || raw.issueDate || today).trim(),
    dueDate: String(raw.dueDate || raw.issueDate || today).trim(),
    currency: String(raw.currency || (raw.targetFormat === 'KSEF_FA3' ? 'PLN' : 'EUR')).trim().toUpperCase(),
    buyerReference: String(raw.buyerReference || '').trim(),
    seller: {
      name: String(raw.seller?.name || raw.sellerName || '').trim(),
      taxId: String(raw.seller?.taxId || raw.sellerTaxId || '').trim(),
      street: String(raw.seller?.street || raw.sellerStreet || '').trim(),
      postalCode: String(raw.seller?.postalCode || raw.sellerPostalCode || '').trim(),
      city: String(raw.seller?.city || raw.sellerCity || '').trim(),
      country: String(raw.seller?.country || raw.sellerCountry || (raw.targetFormat === 'KSEF_FA3' ? 'PL' : 'DE')).trim().toUpperCase(),
    },
    buyer: {
      name: String(raw.buyer?.name || raw.buyerName || '').trim(),
      taxId: String(raw.buyer?.taxId || raw.buyerTaxId || '').trim(),
      street: String(raw.buyer?.street || raw.buyerStreet || '').trim(),
      postalCode: String(raw.buyer?.postalCode || raw.buyerPostalCode || '').trim(),
      city: String(raw.buyer?.city || raw.buyerCity || '').trim(),
      country: String(raw.buyer?.country || raw.buyerCountry || (raw.targetFormat === 'KSEF_FA3' ? 'PL' : 'DE')).trim().toUpperCase(),
    },
    iban: cleanId(raw.iban || raw.payment?.iban || ''),
    lines,
    vatGroups: Array.from(vatGroups.values()),
    totals: { netTotal, vatTotal, grossTotal },
  };
}

/**
 * Generates official-structure Poland KSeF FA(3) XML (schema 1-0E).
 */
function generateKsefFa3Xml(raw) {
  const d = normalizePayload({ ...raw, targetFormat: 'KSEF_FA3' });
  const sellerNip = cleanId(d.seller.taxId).replace(/^PL/, '');
  const buyerNip = cleanId(d.buyer.taxId).replace(/^PL/, '');
  const nowIso = new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');

  // Map VAT rate buckets to FA(3) P_13_* / P_14_* tags in strict schema sequence
  const buckets = { r23: [0, 0], r8: [0, 0], r5: [0, 0], r0: 0, zw: 0 };
  for (const g of d.vatGroups) {
    if (g.rate === '23' || g.rate === '22') {
      buckets.r23[0] = round2(buckets.r23[0] + g.net);
      buckets.r23[1] = round2(buckets.r23[1] + g.vat);
    } else if (g.rate === '8' || g.rate === '7') {
      buckets.r8[0] = round2(buckets.r8[0] + g.net);
      buckets.r8[1] = round2(buckets.r8[1] + g.vat);
    } else if (g.rate === '5') {
      buckets.r5[0] = round2(buckets.r5[0] + g.net);
      buckets.r5[1] = round2(buckets.r5[1] + g.vat);
    } else if (g.rate.toLowerCase() === 'zw') {
      buckets.zw = round2(buckets.zw + g.net);
    } else {
      buckets.r0 = round2(buckets.r0 + g.net);
    }
  }

  const taxTags = [];
  if (buckets.r23[0] !== 0 || buckets.r23[1] !== 0) {
    taxTags.push(`    <P_13_1>${fmt2(buckets.r23[0])}</P_13_1>`);
    taxTags.push(`    <P_14_1>${fmt2(buckets.r23[1])}</P_14_1>`);
  }
  if (buckets.r8[0] !== 0 || buckets.r8[1] !== 0) {
    taxTags.push(`    <P_13_2>${fmt2(buckets.r8[0])}</P_13_2>`);
    taxTags.push(`    <P_14_2>${fmt2(buckets.r8[1])}</P_14_2>`);
  }
  if (buckets.r5[0] !== 0 || buckets.r5[1] !== 0) {
    taxTags.push(`    <P_13_3>${fmt2(buckets.r5[0])}</P_13_3>`);
    taxTags.push(`    <P_14_3>${fmt2(buckets.r5[1])}</P_14_3>`);
  }
  if (buckets.r0 !== 0) {
    taxTags.push(`    <P_13_6_1>${fmt2(buckets.r0)}</P_13_6_1>`);
  }
  if (buckets.zw !== 0) {
    taxTags.push(`    <P_13_7>${fmt2(buckets.zw)}</P_13_7>`);
  }

  const lineBlocks = d.lines.map((l) => `      <FaWiersz>
        <NrWierszaFa>${l.lineNo}</NrWierszaFa>
        <P_7>${esc(l.description)}</P_7>
        <P_8A>${esc(l.unit || 'szt')}</P_8A>
        <P_8B>${l.quantity}</P_8B>
        <P_9A>${fmt2(l.unitPriceNet)}</P_9A>
        <P_11>${fmt2(l.netAmount)}</P_11>
        <P_12>${esc(l.vatRate)}</P_12>
      </FaWiersz>`).join('\n');

  const sellerLine2 = `${d.seller.postalCode} ${d.seller.city}`.trim();
  const buyerLine2 = `${d.buyer.postalCode} ${d.buyer.city}`.trim();

  return `<?xml version="1.0" encoding="UTF-8"?>
<Faktura xmlns="http://crd.gov.pl/wzor/2025/06/25/13775/"
         xmlns:etd="http://crd.gov.pl/xml/schematy/dziedzinowe/mf/2022/01/05/eD/DefinicjeTypy/"
         xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">
  <Naglowek>
    <KodFormularza kodSystemowy="FA (3)" wersjaSchemy="1-0E">FA</KodFormularza>
    <WariantFormularza>3</WariantFormularza>
    <DataWytworzeniaFa>${nowIso}</DataWytworzeniaFa>
    <SystemInfo>FakturaGrid Local Generator</SystemInfo>
  </Naglowek>
  <Podmiot1>
    <DaneIdentyfikacyjne>
      <NIP>${esc(sellerNip)}</NIP>
      <Nazwa>${esc(d.seller.name)}</Nazwa>
    </DaneIdentyfikacyjne>
    <Adres>
      <KodKraju>${esc(d.seller.country || 'PL')}</KodKraju>
      <AdresL1>${esc(d.seller.street || '-')}</AdresL1>
      ${sellerLine2 ? `<AdresL2>${esc(sellerLine2)}</AdresL2>` : ''}
    </Adres>
  </Podmiot1>
  <Podmiot2>
    <DaneIdentyfikacyjne>
      ${buyerNip ? `<NIP>${esc(buyerNip)}</NIP>` : '<BrakID>1</BrakID>'}
      <Nazwa>${esc(d.buyer.name)}</Nazwa>
    </DaneIdentyfikacyjne>
    <Adres>
      <KodKraju>${esc(d.buyer.country || 'PL')}</KodKraju>
      <AdresL1>${esc(d.buyer.street || '-')}</AdresL1>
      ${buyerLine2 ? `<AdresL2>${esc(buyerLine2)}</AdresL2>` : ''}
    </Adres>
  </Podmiot2>
  <Fa>
    <KodWaluty>${esc(d.currency)}</KodWaluty>
    <P_1>${esc(d.issueDate)}</P_1>
    <P_2>${esc(d.invoiceNumber)}</P_2>
    <P_6>${esc(d.saleDate)}</P_6>
${taxTags.join('\n')}
    <P_15>${fmt2(d.totals.grossTotal)}</P_15>
    <Adnotacje>
      <P_16>2</P_16>
      <P_17>2</P_17>
      <P_18>2</P_18>
      <P_18A>2</P_18A>
      <Zwolnienie><P_19N>1</P_19N></Zwolnienie>
      <NoweSrodkiTransportu><P_22N>1</P_22N></NoweSrodkiTransportu>
      <P_23>2</P_23>
      <PMarzy><P_PMarzyN>1</P_PMarzyN></PMarzy>
    </Adnotacje>
    <RodzajFaktury>VAT</RodzajFaktury>
    <FaWiersze>
${lineBlocks}
    </FaWiersze>
    <Platnosc>
      <TerminPlatnosci>
        <Termin>${esc(d.dueDate)}</Termin>
      </TerminPlatnosci>
      <FormaPlatnosci>6</FormaPlatnosci>
      ${d.iban ? `<RachunekBankowy><NrRB>${esc(d.iban)}</NrRB></RachunekBankowy>` : ''}
    </Platnosc>
  </Fa>
</Faktura>
`;
}

/**
 * Generates EN 16931 UBL 2.1 XML for Germany XRechnung 3.0 or EU Peppol BIS Billing 3.0.
 */
function generateUblEn16931Xml(raw, profile = 'XRECHNUNG_UBL') {
  const d = normalizePayload({ ...raw, targetFormat: profile });
  const isXRechnung = profile === 'XRECHNUNG_UBL';
  const customizationId = isXRechnung
    ? 'urn:cen.eu:en16931:2017#compliant#urn:xeinkauf.de:kosit:xrechnung_3.0'
    : 'urn:cen.eu:en16931:2017#compliant#urn:fdc:peppol.eu:2017:poacc:billing:3.0';
  const buyerRef = d.buyerReference || (isXRechnung ? '000-00000-00' : d.invoiceNumber);

  const taxSubtotals = d.vatGroups.map((g) => {
    const cat = g.pct > 0 ? 'S' : 'Z';
    return `    <cac:TaxSubtotal>
      <cbc:TaxableAmount currencyID="${esc(d.currency)}">${fmt2(g.net)}</cbc:TaxableAmount>
      <cbc:TaxAmount currencyID="${esc(d.currency)}">${fmt2(g.vat)}</cbc:TaxAmount>
      <cac:TaxCategory>
        <cbc:ID>${cat}</cbc:ID>
        <cbc:Percent>${g.pct}</cbc:Percent>
        <cac:TaxScheme><cbc:ID>VAT</cbc:ID></cac:TaxScheme>
      </cac:TaxCategory>
    </cac:TaxSubtotal>`;
  }).join('\n');

  const lineBlocks = d.lines.map((l) => {
    const cat = l.vatPct > 0 ? 'S' : 'Z';
    const unitCode = l.unit && /^[A-Z0-9]{2,3}$/.test(l.unit) ? l.unit : 'H87';
    return `  <cac:InvoiceLine>
    <cbc:ID>${l.lineNo}</cbc:ID>
    <cbc:InvoicedQuantity unitCode="${esc(unitCode)}">${l.quantity}</cbc:InvoicedQuantity>
    <cbc:LineExtensionAmount currencyID="${esc(d.currency)}">${fmt2(l.netAmount)}</cbc:LineExtensionAmount>
    <cac:Item>
      <cbc:Name>${esc(l.description)}</cbc:Name>
      <cac:ClassifiedTaxCategory>
        <cbc:ID>${cat}</cbc:ID>
        <cbc:Percent>${l.vatPct}</cbc:Percent>
        <cac:TaxScheme><cbc:ID>VAT</cbc:ID></cac:TaxScheme>
      </cac:ClassifiedTaxCategory>
    </cac:Item>
    <cac:Price>
      <cbc:PriceAmount currencyID="${esc(d.currency)}">${fmt2(l.unitPriceNet)}</cbc:PriceAmount>
    </cac:Price>
  </cac:InvoiceLine>`;
  }).join('\n');

  return `<?xml version="1.0" encoding="UTF-8"?>
<Invoice xmlns="urn:oasis:names:specification:ubl:schema:xsd:Invoice-2"
         xmlns:cac="urn:oasis:names:specification:ubl:schema:xsd:CommonAggregateComponents-2"
         xmlns:cbc="urn:oasis:names:specification:ubl:schema:xsd:CommonBasicComponents-2">
  <cbc:CustomizationID>${customizationId}</cbc:CustomizationID>
  <cbc:ProfileID>urn:fdc:peppol.eu:2017:poacc:billing:01:1.0</cbc:ProfileID>
  <cbc:ID>${esc(d.invoiceNumber)}</cbc:ID>
  <cbc:IssueDate>${esc(d.issueDate)}</cbc:IssueDate>
  <cbc:DueDate>${esc(d.dueDate)}</cbc:DueDate>
  <cbc:InvoiceTypeCode>380</cbc:InvoiceTypeCode>
  <cbc:DocumentCurrencyCode>${esc(d.currency)}</cbc:DocumentCurrencyCode>
  <cbc:BuyerReference>${esc(buyerRef)}</cbc:BuyerReference>
  <cac:AccountingSupplierParty>
    <cac:Party>
      <cac:PartyName><cbc:Name>${esc(d.seller.name)}</cbc:Name></cac:PartyName>
      <cac:PostalAddress>
        <cbc:StreetName>${esc(d.seller.street || '-')}</cbc:StreetName>
        <cbc:CityName>${esc(d.seller.city || '-')}</cbc:CityName>
        <cbc:PostalZone>${esc(d.seller.postalCode || '00000')}</cbc:PostalZone>
        <cac:Country><cbc:IdentificationCode>${esc(d.seller.country || 'DE')}</cbc:IdentificationCode></cac:Country>
      </cac:PostalAddress>
      <cac:PartyTaxScheme>
        <cbc:CompanyID>${esc(d.seller.taxId)}</cbc:CompanyID>
        <cac:TaxScheme><cbc:ID>VAT</cbc:ID></cac:TaxScheme>
      </cac:PartyTaxScheme>
      <cac:PartyLegalEntity><cbc:RegistrationName>${esc(d.seller.name)}</cbc:RegistrationName></cac:PartyLegalEntity>
    </cac:Party>
  </cac:AccountingSupplierParty>
  <cac:AccountingCustomerParty>
    <cac:Party>
      <cac:PartyName><cbc:Name>${esc(d.buyer.name)}</cbc:Name></cac:PartyName>
      <cac:PostalAddress>
        <cbc:StreetName>${esc(d.buyer.street || '-')}</cbc:StreetName>
        <cbc:CityName>${esc(d.buyer.city || '-')}</cbc:CityName>
        <cbc:PostalZone>${esc(d.buyer.postalCode || '00000')}</cbc:PostalZone>
        <cac:Country><cbc:IdentificationCode>${esc(d.buyer.country || 'DE')}</cbc:IdentificationCode></cac:Country>
      </cac:PostalAddress>
      ${d.buyer.taxId ? `<cac:PartyTaxScheme><cbc:CompanyID>${esc(d.buyer.taxId)}</cbc:CompanyID><cac:TaxScheme><cbc:ID>VAT</cbc:ID></cac:TaxScheme></cac:PartyTaxScheme>` : ''}
      <cac:PartyLegalEntity><cbc:RegistrationName>${esc(d.buyer.name)}</cbc:RegistrationName></cac:PartyLegalEntity>
    </cac:Party>
  </cac:AccountingCustomerParty>
  ${d.iban ? `<cac:PaymentMeans>
    <cbc:PaymentMeansCode>58</cbc:PaymentMeansCode>
    <cac:PayeeFinancialAccount><cbc:ID>${esc(d.iban)}</cbc:ID></cac:PayeeFinancialAccount>
  </cac:PaymentMeans>` : ''}
  <cac:TaxTotal>
    <cbc:TaxAmount currencyID="${esc(d.currency)}">${fmt2(d.totals.vatTotal)}</cbc:TaxAmount>
${taxSubtotals}
  </cac:TaxTotal>
  <cac:LegalMonetaryTotal>
    <cbc:LineExtensionAmount currencyID="${esc(d.currency)}">${fmt2(d.totals.netTotal)}</cbc:LineExtensionAmount>
    <cbc:TaxExclusiveAmount currencyID="${esc(d.currency)}">${fmt2(d.totals.netTotal)}</cbc:TaxExclusiveAmount>
    <cbc:TaxInclusiveAmount currencyID="${esc(d.currency)}">${fmt2(d.totals.grossTotal)}</cbc:TaxInclusiveAmount>
    <cbc:PayableAmount currencyID="${esc(d.currency)}">${fmt2(d.totals.grossTotal)}</cbc:PayableAmount>
  </cac:LegalMonetaryTotal>
${lineBlocks}
</Invoice>
`;
}

function generateEInvoiceXml(raw) {
  const fmt = raw.targetFormat || 'KSEF_FA3';
  if (fmt === 'KSEF_FA3') return generateKsefFa3Xml(raw);
  if (fmt === 'PEPPOL_BIS3') return generateUblEn16931Xml(raw, 'PEPPOL_BIS3');
  return generateUblEn16931Xml(raw, 'XRECHNUNG_UBL');
}

/**
 * Parses a CSV table (auto-detecting `;` vs `,`) into grouped invoice payloads for bulk XML generation.
 * Expected columns: InvoiceNumber,IssueDate,DueDate,Currency,SellerName,SellerTaxId,SellerCountry,BuyerName,BuyerTaxId,BuyerCountry,IBAN,BuyerReference,Description,Qty,Unit,UnitPriceNet,VatRate
 */
function parseGeneratorCsv(csvText) {
  const clean = String(csvText || '').replace(/^\uFEFF/, '').trim();
  if (!clean) return [];

  const rawLines = clean.split(/\r?\n/).filter((l) => l.trim().length > 0);
  if (rawLines.length < 2) return [];

  const headerLine = rawLines[0];
  const delimiter = (headerLine.split(';').length > headerLine.split(',').length) ? ';' : ',';

  const splitRow = (line) => {
    const out = [];
    let cur = '';
    let inQ = false;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (inQ) {
        if (ch === '"' && line[i + 1] === '"') { cur += '"'; i++; }
        else if (ch === '"') inQ = false;
        else cur += ch;
      } else if (ch === '"') {
        inQ = true;
      } else if (ch === delimiter) {
        out.push(cur.trim());
        cur = '';
      } else {
        cur += ch;
      }
    }
    out.push(cur.trim());
    return out;
  };

  const headers = splitRow(headerLine).map((h) => h.toLowerCase().replace(/[^a-z0-9]/g, ''));
  const col = (row, ...names) => {
    for (const n of names) {
      const idx = headers.indexOf(n.toLowerCase());
      if (idx !== -1 && row[idx] !== undefined) return row[idx];
    }
    return '';
  };

  const grouped = new Map();
  for (let i = 1; i < rawLines.length; i++) {
    const r = splitRow(rawLines[i]);
    const invNo = col(r, 'invoicenumber', 'nrfaktury', 'rechnungsnr', 'number') || `INV-${i}`;
    if (!grouped.has(invNo)) {
      grouped.set(invNo, {
        invoiceNumber: invNo,
        issueDate: col(r, 'issuedate', 'data', 'datum'),
        dueDate: col(r, 'duedate', 'termin', 'faelligkeit'),
        currency: col(r, 'currency', 'waluta', 'waehrung'),
        buyerReference: col(r, 'buyerreference', 'leitwegid'),
        iban: col(r, 'iban', 'nrrb', 'konto'),
        seller: {
          name: col(r, 'sellername', 'sprzedawca', 'verkaeufer'),
          taxId: col(r, 'sellertaxid', 'sellernip', 'nip', 'ustid'),
          street: col(r, 'sellerstreet', 'ulicasprzedawcy'),
          postalCode: col(r, 'sellerpostalcode'),
          city: col(r, 'sellercity'),
          country: col(r, 'sellercountry'),
        },
        buyer: {
          name: col(r, 'buyername', 'nabywca', 'kaeufer'),
          taxId: col(r, 'buyertaxid', 'buyernip'),
          street: col(r, 'buyerstreet'),
          postalCode: col(r, 'buyerpostalcode'),
          city: col(r, 'buyercity'),
          country: col(r, 'buyercountry'),
        },
        lines: [],
      });
    }
    grouped.get(invNo).lines.push({
      description: col(r, 'description', 'opis', 'pozycja', 'item'),
      quantity: Number((col(r, 'qty', 'quantity', 'ilosc') || '1').replace(',', '.')),
      unit: col(r, 'unit', 'jm', 'einheit') || 'szt',
      unitPriceNet: Number((col(r, 'unitpricenet', 'cenanetto', 'preisnetto') || '0').replace(',', '.')),
      vatRate: col(r, 'vatrate', 'vat', 'stawkavat', 'mwst') || '23',
    });
  }

  return Array.from(grouped.values());
}

// ===== APIFY ACTOR ENTRYPOINT (Pay-Per-Event & MCP Ready — Validate + Generate) =====
await Actor.init();

const input = (await Actor.getInput()) || {};
const mode = input.mode || 'validate';

if (mode === 'generate') {
  const targetFormat = input.targetFormat || 'KSEF_FA3';
  const payloads = Array.isArray(input.generateInvoices) && input.generateInvoices.length > 0
    ? input.generateInvoices
    : (input.csvText ? parseGeneratorCsv(input.csvText) : []);

  if (payloads.length === 0) {
    await Actor.pushData({
      error: 'In generate mode, pass either "generateInvoices" (array of invoice objects) or "csvText" (CSV string).',
      supportedTargetFormats: ['KSEF_FA3', 'XRECHNUNG_UBL', 'PEPPOL_BIS3'],
    });
    await Actor.exit();
  }

  const zipEntries = [];
  for (let i = 0; i < payloads.length; i++) {
    const p = { ...payloads[i], targetFormat: payloads[i].targetFormat || targetFormat };
    const xml = generateEInvoiceXml(p);
    const fileName = `${formatInvoiceFilename({ issueDate: p.issueDate, seller: { taxId: p.seller?.taxId || p.sellerTaxId }, invoiceNumber: p.invoiceNumber, format: p.targetFormat })}.xml`;
    const verified = parseEInvoiceXml(xml, fileName);
    zipEntries.push({ name: fileName, data: xml });
    try {
      await Actor.charge({ eventName: 'invoice-processed', count: 1 });
    } catch (_e) {}
    await Actor.pushData({
      mode: 'generate',
      fileName,
      targetFormat: p.targetFormat,
      audit: verified.audit,
      totals: verified.totals,
      xml,
    });
  }

  if (zipEntries.length > 0) {
    const zipBytes = buildZipArchive(zipEntries);
    await Actor.setValue('GENERATED_XML_PACK.zip', Buffer.from(zipBytes), { contentType: 'application/zip' });
  }
  await Actor.exit();
}

// Default: mode === 'validate'
const rawInvoices = Array.isArray(input.invoices) ? input.invoices : [];
if (rawInvoices.length === 0) {
  await Actor.pushData({
    info: 'No invoices supplied. Pass input.invoices: [{ fileName, xml }] or [{ fileName, pdfBase64 }], or use mode="generate" with generateInvoices/csvText.',
    supportedFormats: ['KSeF FA(3)', 'KSeF FA(2)', 'XRechnung (UBL & CII)', 'ZUGFeRD (PDF/A-3)', 'Factur-X (PDF/A-3)', 'Peppol BIS 3.0'],
  });
  await Actor.exit();
}

const parsed = [];
const failed = [];

for (let i = 0; i < rawInvoices.length; i++) {
  const item = rawInvoices[i] || {};
  const fileName = item.fileName || `invoice_${i + 1}.xml`;
  try {
    let inv;
    if (item.xml) {
      inv = parseEInvoiceXml(item.xml, fileName);
    } else if (item.pdfBase64) {
      const buf = Buffer.from(item.pdfBase64, 'base64');
      inv = await parseEInvoiceFileBytes(new Uint8Array(buf), fileName);
    } else {
      throw new Error('Each item must contain either "xml" (string) or "pdfBase64" (base64 PDF/A-3 string).');
    }
    parsed.push(inv);
  } catch (err) {
    failed.push({ fileName, error: err.message });
  }
}

detectBatchDuplicates(parsed);

for (const inv of parsed) {
  try {
    await Actor.charge({ eventName: 'invoice-processed', count: 1 });
  } catch (_e) {}
  await Actor.pushData(inv);
}

if (input.exportXlsx !== false && parsed.length > 0) {
  const xlsxBytes = buildMasterXlsx(parsed);
  await Actor.setValue(
    'MASTER_LEDGER.xlsx',
    Buffer.from(xlsxBytes),
    { contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }
  );
  const csv = buildInvoicesCsv(parsed, input.csvDelimiter || ';');
  await Actor.setValue('LEDGER.csv', csv, { contentType: 'text/csv; charset=utf-8' });
  const datevCsv = buildDatevCsv(parsed);
  await Actor.setValue('DATEV_LEDGER.csv', datevCsv, { contentType: 'text/csv; charset=utf-8' });
}

await Actor.setValue('SUMMARY.json', {
  processed: parsed.length,
  failedCount: failed.length,
  validCount: parsed.filter((x) => x.audit.status === 'VALID').length,
  warningCount: parsed.filter((x) => x.audit.status === 'WARNING').length,
  errorCount: parsed.filter((x) => x.audit.status === 'ERROR').length,
  failed,
});

await Actor.exit();
