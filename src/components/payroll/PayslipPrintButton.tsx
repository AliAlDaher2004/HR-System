'use client';

import React from 'react';

import { Printer } from 'lucide-react';
import { Button } from '@/components/ui';

export function PayslipPrintButton() {
  return <Button onClick={() => window.print()} className="flex items-center gap-1.5">
    <Printer className="w-4 h-4" />
    طباعة قسيمة الراتب (A4)
  </Button>;
}
