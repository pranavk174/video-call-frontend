import "./globals.css";

export const metadata = {
  title: "Video Call App",
  description: "Next.js + Express + WebRTC video call",
};

export default function RootLayout({ children }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
