import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  /* config options here */
  images: {
    remotePatterns: [
      {
        protocol: "https",
        hostname: "prawez.com",
      },
      {
        protocol: "http",
        hostname: "localhost",
        port: "3000",
      },
      {
        protocol: "https",
        hostname: "images.unsplash.com",
        port: "",
        pathname: "/**",
      },
    ],
  },

  async redirects() {
    return [
      {
        source: "/services/next-js-development-services",
        destination: "/services/next-js-development",
        permanent: true,
      },
      {
        source: "/hire_for_tasks",
        destination: "/hire-for-tasks",
        permanent: true,
      },
    ];
  },
};

export default nextConfig;

// import type { NextConfig } from "next";

// const nextConfig: NextConfig = {
//   /* config options here */
//   images: {
//     remotePatterns: [
//       {
//         protocol: "https",
//         hostname: "prawez.com",
//       },
//       {
//         protocol: "http",
//         hostname: "localhost",
//         port: "3000",
//       },
//     ],
//   },
//   // images: {
//   //      domains: ['prawez.com', 'http://localhost:3000'],
//   //    },
// };

// export default nextConfig;
