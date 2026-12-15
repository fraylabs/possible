import type { Metadata, Viewport } from "next";
import type { ReactNode } from "react";
import localFont from "next/font/local";
import { siteDescription, siteUrl } from "./_metadata";
import { possibleVersion } from "../src/public-content";
import { BackendProvider } from "../src/backend-provider";
import { PageVisits } from "../src/page-visits";
import "../src/styles.css";

const manrope = localFont({
  src: "./fonts/manrope.ttf",
  weight: "400 800",
  variable: "--font-manrope",
});
const newsreader = localFont({
  src: "./fonts/newsreader.ttf",
  weight: "400 500",
  variable: "--font-newsreader",
});
const dmMono = localFont({
  src: [
    { path: "./fonts/dm-mono-regular.ttf", weight: "400" },
    { path: "./fonts/dm-mono-medium.ttf", weight: "500" },
  ],
  variable: "--font-dm-mono",
});

export const metadata: Metadata = {
  metadataBase: new URL(siteUrl),
  title: {
    default: "Possible — Skills and their results",
    template: "%s — Possible",
  },
  description: siteDescription,
  applicationName: "Possible",
  icons: { icon: [{ url: "/favicon.ico", sizes: "32x32" }, { url: "/mark.svg", type: "image/svg+xml" }], apple: "/apple-touch-icon.png" },
  creator: "Fray Labs",
  publisher: "Fray Labs",
  category: "developer tools",
  keywords: ["AI agent skills", "Claude Code skills", "Codex skills", "AI video", "prompts", "developer tools"],
  robots: {
    index: true,
    follow: true,
    googleBot: {
      index: true,
      follow: true,
      "max-image-preview": "large",
      "max-snippet": -1,
      "max-video-preview": -1,
    },
  },
};

export const viewport: Viewport = {
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#faf7f1" },
    { media: "(prefers-color-scheme: dark)", color: "#171614" },
  ],
};

const themeScript = `(function(){try{var t=localStorage.getItem("possible-theme");document.documentElement.dataset.theme=t==="light"||t==="dark"?t:"system"}catch(e){document.documentElement.dataset.theme="system"}})();`;

const discoveryGraph = {
  "@context": "https://schema.org",
  "@graph": [
    {
      "@type": "WebSite",
      "@id": `${siteUrl}/#website`,
      name: "Possible",
      alternateName: "Possible.sh",
      url: `${siteUrl}/`,
      description: siteDescription,
      inLanguage: "en",
    },
    {
      "@type": "SoftwareSourceCode",
      "@id": `${siteUrl}/#software`,
      name: "Possible",
      alternateName: "Possible.sh",
      description: siteDescription,
      url: `${siteUrl}/`,
      codeRepository: "https://github.com/fraylabs/possible",
      downloadUrl: "https://possible.sh/install.sh",
      programmingLanguage: ["TypeScript", "JavaScript"],
      runtimePlatform: "Codex",
      softwareVersion: possibleVersion,
      license: "https://spdx.org/licenses/MIT.html",
      isAccessibleForFree: true,
      sameAs: [
        "https://github.com/fraylabs/possible",
        "https://youtu.be/s35aGhVI2Eo",
      ],
    },
  ],
};

export default function RootLayout({ children }: Readonly<{ children: ReactNode }>) {
  return (
    <html lang="en" className={`${manrope.variable} ${newsreader.variable} ${dmMono.variable}`} suppressHydrationWarning>
      <head><script dangerouslySetInnerHTML={{ __html: themeScript }} /></head>
      <body>
        <PageVisits />
        <BackendProvider>{children}</BackendProvider>
        <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify(discoveryGraph) }} />
      </body>
    </html>
  );
}
