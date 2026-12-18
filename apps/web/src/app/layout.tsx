import "./globals.css";
import type { Metadata } from "next";

export const metadata: Metadata = {
  title: "Premiere Studio Hybrid — Cloud AI Video & Multi-Device Premiere Control",
  description: "Hybrid Web + Cloud + Desktop Agent platform for AI Video Editing, 2-Phase Scene Design Preview, and Multi-Device Adobe Premiere Pro Automation.",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="vi">
      <body>{children}</body>
    </html>
  );
}
