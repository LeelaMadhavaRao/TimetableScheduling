import type { MetadataRoute } from "next"

/** Makes the site installable on phones and computers */
export default function manifest(): MetadataRoute.Manifest {
  return {
    name: "Timetable Scheduling System",
    short_name: "Timetable",
    description: "Create, edit and share clash-free college timetables",
    start_url: "/",
    display: "standalone",
    background_color: "#0f172a",
    theme_color: "#0f172a",
    icons: [
      { src: "/icon-192.png", sizes: "192x192", type: "image/png" },
      { src: "/icon-512.png", sizes: "512x512", type: "image/png", purpose: "any" },
      { src: "/icon.svg", sizes: "any", type: "image/svg+xml" },
    ],
  }
}
