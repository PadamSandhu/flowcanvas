const nextConfig = {
  reactStrictMode: true,
  async rewrites() {
    const apiBase = process.env.FLOWCANVAS_API_URL || 'http://127.0.0.1:4100';
    return [
      {
        source: '/api/:path*',
        destination: `${apiBase}/api/:path*`
      }
    ];
  }
};

module.exports = nextConfig;
