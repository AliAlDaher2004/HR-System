import React from 'react';

// Shared by individual and batch receipts so they use the same paper geometry.
export const PAYSLIP_PRINT_CSS = `
  @page { size: A4 portrait; margin: 8mm; }
  @media print {
    html, body {
      width: 100% !important;
      height: auto !important;
      min-height: 0 !important;
      margin: 0 !important;
      padding: 0 !important;
      background: white !important;
      -webkit-print-color-adjust: exact !important;
      print-color-adjust: exact !important;
    }
    body > .min-h-screen { min-height: 0 !important; }
    .no-print, nav, header, aside { display: none !important; }
    .app-shell-main, .app-workspace, .payslip-print-root, .payslip-print-pages {
      display: block !important;
      width: 100% !important;
      max-width: none !important;
      min-height: 0 !important;
      margin: 0 !important;
      padding: 0 !important;
      overflow: visible !important;
    }
    .payslip-page-wrapper {
      width: 100% !important;
      height: 280mm !important;
      margin: 0 !important;
      padding: 0 !important;
      border: 0 !important;
      border-radius: 0 !important;
      box-shadow: none !important;
      box-sizing: border-box !important;
      break-inside: avoid;
      page-break-inside: avoid;
      break-after: page;
      page-break-after: always;
    }
    .payslip-page-wrapper:last-child { break-after: auto; page-break-after: auto; }
    .payslip-card {
      display: flex !important;
      flex-direction: column !important;
      width: 100% !important;
      max-width: none !important;
      height: 280mm !important;
      box-sizing: border-box !important;
      margin: 0 !important;
      padding: 6mm !important;
      border: 1.5pt solid #1e293b !important;
      border-radius: 0 !important;
      box-shadow: none !important;
      break-inside: avoid;
      page-break-inside: avoid;
    }
    .payslip-header, .payslip-metadata, .payslip-net-box, .payslip-signatures { flex-shrink: 0; }
    .payslip-employee-name {
      min-width: 0;
      white-space: normal !important;
      overflow: visible !important;
      overflow-wrap: anywhere;
      font-size: 12pt !important;
      line-height: 1.5 !important;
    }
    .payslip-period-row { grid-template-columns: minmax(0, 1fr) minmax(0, 2fr) !important; }
    .payslip-period-row > div { grid-column: auto !important; }
    .payslip-details-row { grid-template-columns: repeat(4, minmax(0, 1fr)) !important; }
    .payslip-earnings-grid { flex: 1; min-height: 0; gap: 3mm !important; }
    .payslip-ledger-panel, .payslip-ledger-content { display: flex; flex-direction: column; }
    .payslip-ledger-content, .payslip-ledger-content > table { flex: 1; }
    .payslip-ledger-content td { padding: 1.8mm 2.5mm !important; font-size: 10pt !important; line-height: 1.35; }
    .payslip-net-box { margin-top: 3mm !important; }
    .payslip-signatures { margin-top: 4mm !important; padding-top: 3mm !important; }
  }
`;

export function PayslipPrintStyles() {
  return <style>{PAYSLIP_PRINT_CSS}</style>;
}
