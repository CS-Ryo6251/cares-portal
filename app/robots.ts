import type { MetadataRoute } from 'next'

// AIの学習・収集用クローラー。絞り込み条件つきのURL（?area=…&page=… など）を
// 組み合わせの数だけ巡回し、1日10万回以上のサーバー処理を発生させていた。
// 事業所ページなどの正規のURLは引き続き読める。検索エンジン（Google等）の扱いは変えない。
const AI_CRAWLERS = [
  'GPTBot',
  'meta-externalagent',
  'meta-webindexer',
  'Amazonbot',
  'ClaudeBot',
  'CCBot',
  'Bytespider',
  'Applebot-Extended',
]

export default function robots(): MetadataRoute.Robots {
  return {
    rules: [
      {
        userAgent: '*',
        allow: '/',
        disallow: ['/api/'],
      },
      {
        userAgent: AI_CRAWLERS,
        allow: '/',
        disallow: ['/api/', '/*?'],
      },
    ],
    sitemap: 'https://cares.carespace.jp/sitemap.xml',
  }
}
