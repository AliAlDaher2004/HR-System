import React from 'react';

export function AttendancePrintStyles() {
  return <style>{`
        @media print {
          @page {
            size: A4 portrait;
            margin: 8mm 6mm 8mm 6mm;
          }
          
          html, body {
            width: 100% !important;
            height: auto !important;
            margin: 0 !important;
            padding: 0 !important;
            background: white !important;
            font-size: 7.5pt !important;
            -webkit-print-color-adjust: exact !important;
            print-color-adjust: exact !important;
          }
          
          .no-print, nav, header, aside, button, a, .win-titlebar, .win-toolbar, .win-statusbar {
            display: none !important;
          }

          main {
            padding: 0 !important;
            margin: 0 !important;
            background: white !important;
          }

          .print-container {
            width: 100% !important;
            max-width: 100% !important;
            padding: 0 !important;
            margin: 0 !important;
            box-shadow: none !important;
            border: none !important;
          }

          .print-table {
            width: 100% !important;
            table-layout: fixed !important;
            border-collapse: collapse !important;
            border: 1pt solid #0f172a !important;
          }

          .print-table th {
            padding: 5px 2px !important;
            border: 0.75pt solid #0f172a !important;
            font-size: 8pt !important;
            font-weight: 700 !important;
            background-color: #F1F5F9 !important;
            text-align: center !important;
          }

          .print-table td {
            padding: 4px 2px !important;
            border: 0.5pt solid #334155 !important;
            font-size: 8pt !important;
            height: 30px !important;
          }

          .company-header {
            margin-bottom: 6px !important;
            padding-bottom: 4px !important;
            border-bottom: 1.5pt solid #0f172a !important;
          }
        
          html, body, body > .min-h-screen { min-height: 0 !important; }
          .app-shell-main, .app-workspace, .attendance-month-print { max-width: none !important; margin: 0 !important; padding: 0 !important; }
          .attendance-day-sheet { break-after: page; page-break-after: always; }
          .attendance-day-sheet:last-child { break-after: auto; page-break-after: auto; }
          .attendance-table-scroll { overflow: visible !important; }
          .print-table thead { display: table-header-group; }
          .print-table tr { break-inside: avoid; page-break-inside: avoid; }
}
`}</style>;
}
