import type { NextConfig } from "next";

// 정적 배포가 필요하면 output: "export" 를 켜세요. (에이전트 API는 Spring Boot가 담당)
const nextConfig: NextConfig = {
  reactStrictMode: true,
};

export default nextConfig;
