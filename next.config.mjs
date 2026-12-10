// Backend (Express + Socket.io) laptop par kahan chal raha hai
const BACKEND_URL = process.env.BACKEND_URL || "http://localhost:3002";

/** @type {import('next').NextConfig} */
const nextConfig = {
  // Strict mode development me useEffect ko 2 baar chalata hai.
  // Isse camera aur socket 2 baar start hote hain aur beginners confuse hote hain, isliye band kiya hai.
  reactStrictMode: false,

  // Dev tunnel (dusre device) se app kholne ki permission
  allowedDevOrigins: ["*.devtunnels.ms"],

  // Socket.io ka URL "/socket.io/" (aakhir me slash) hota hai.
  // Next.js us slash ko hata deta hai, isliye yeh redirect band kiya hai.
  skipTrailingSlashRedirect: true,

  // PROXY: browser "/socket.io/..." par request bhejega, Next.js use backend tak pahuncha dega.
  // Fayda: phone ko sirf frontend ka ek hi link chahiye, backend ka alag link/tunnel nahi.
  async rewrites() {
    return [
      { source: "/socket.io/", destination: `${BACKEND_URL}/socket.io/` },
      {
        source: "/socket.io/:path*",
        destination: `${BACKEND_URL}/socket.io/:path*`,
      },
    ];
  },

  images: {
    remotePatterns: [
      {
        protocol: "http",
        hostname: "res.cloudinary.com",
      },
      {
        protocol: "https",
        hostname: "i.pravatar.cc",
      },
      {
        protocol: "https",
        hostname: "res.cloudinary.com",
      },
      {
        protocol: "https",
        hostname: "picsum.photos",
      },
      {
        protocol: "https",
        hostname: "api.dicebear.com",
      },
      {
        protocol: "https",
        hostname: "images.rawpixel.com",
      },
      {
        protocol: "https",
        hostname: "cdn.pixabay.com",
      },
    ],
  },

  // Next.js ko batao ki project ka root yahi folder hai
  turbopack: {
    root: import.meta.dirname,
    // Tailwind CSS ko CSS files process karne do
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
      },
    },
  },
};

export default nextConfig;
