import type { Metadata } from 'next';
import { Provider } from '@/components/provider';
import { appName, siteUrl } from '@/lib/shared';
import './global.css';

export const metadata: Metadata = {
  metadataBase: new URL(siteUrl),
  title: {
    default: `${appName} · 群岛 Archipelago`,
    template: `%s · ${appName}`,
  },
  description:
    '群岛 Archipelago 的官方文档:安装与上手、权限与审批、任务、技能卡、积分,以及给贡献者的本地开发与技能卡格式规范。',
  openGraph: {
    type: 'website',
    locale: 'zh_CN',
    url: siteUrl,
    siteName: appName,
    images: [
      {
        url: '/images/og-zh.png',
        width: 1200,
        height: 630,
        alt: '群岛 Archipelago — 开源本地 AI Agent 团队桌面客户端',
      },
    ],
  },
  twitter: {
    card: 'summary_large_image',
    images: ['/images/og-zh.png'],
  },
  robots: { index: true, follow: true },
};

export default function Layout({ children }: LayoutProps<'/'>) {
  return (
    // 中文首发:lang 固定 zh-CN,不挂 i18n 路由。将来要英文再引入 fumadocs i18n
    <html lang="zh-CN" suppressHydrationWarning>
      <body className="flex flex-col min-h-screen antialiased">
        <Provider>{children}</Provider>
      </body>
    </html>
  );
}
