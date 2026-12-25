import type { Metadata } from "next";
import type { ReactNode } from "react";
import { Providers } from "./providers";
import "./style.css";

export const metadata: Metadata = {
  title: "devi with Next.js",
  description: "Shows cached content first, then asks the server what changed.",
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body>
        <Providers>{children}</Providers>
      </body>
    </html>
  );
}
