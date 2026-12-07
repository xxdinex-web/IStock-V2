"use client";

import { useState } from "react";
import toast from "react-hot-toast";

export function ReceiptActions({ saleId, fileName }: { saleId: string; fileName: string }) {
  const [downloading, setDownloading] = useState(false);

  async function downloadInvoice() {
    setDownloading(true);
    const response = await fetch(`/api/sales/${saleId}/invoice`).catch(() => null);
    setDownloading(false);
    if (!response?.ok) {
      toast.error("Couldn't create the PDF — try again.");
      return;
    }
    const blob = await response.blob();
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `${fileName}.pdf`;
    link.click();
    URL.revokeObjectURL(url);
  }

  return <div className="action-row"><button type="button" onClick={downloadInvoice} disabled={downloading} className="btn btn-md btn-primary">{downloading ? "Preparing…" : "Download Invoice PDF"}</button><button type="button" onClick={() => window.print()} className="btn btn-md btn-secondary">Print Receipt</button></div>;
}
