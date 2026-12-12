import { nimiAppVitePlugin } from '@nimiplatform/app-tools/vite'
import fs from 'node:fs'
import { handleProxy as forwardProxy } from './functions/api/proxy.ts'
import path from 'node:path'
import { Readable } from 'node:stream'
import tailwindcss from '@tailwindcss/vite'
import { tanstackRouter } from '@tanstack/router-plugin/vite'
import react from '@vitejs/plugin-react'
import { defineConfig, type Plugin, type UserConfig } from 'vite'

const MIME: Record<string, string> = {
  '.json': 'application/json; charset=utf-8',
  '.csv': 'text/csv; charset=utf-8',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.avif': 'image/avif',
  '.xml': 'application/xml; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
}

// 开发与预览时：
// 1. 直接挂载仓库根目录下的 data/、thumbs/、img/，避免拷贝 6.8 GB 素材
// 2. 提供 /api/proxy 同源转发接口，解决 DashScope (Qwen) / 火山方舟 (Doubao) 官方接口的浏览器 CORS 限制
function localAssetsAndProxyPlugin(nimiManaged: boolean): Plugin {
  const rootDir = import.meta.dirname
  const prefixes = ['/data/', '/thumbs/', '/img/', '/og-cover.jpg', '/robots.txt', '/sitemap.xml']

  const handleProxy = async (req: any, res: any) => {
    try {
      const method = req.method || 'POST'
      const headers = new Headers()
      for (const [key, value] of Object.entries(req.headers)) {
        if (typeof value === 'string') headers.set(key, value)
      }
      // Share production validation, body limits, redirects and response headers.
      const body = method === 'GET' || method === 'HEAD' ? undefined : Readable.toWeb(req) as ReadableStream<Uint8Array>
      const request = new Request('http://localhost/api/proxy', {
        method, headers, body, ...(body ? { duplex: 'half' } : {}),
      } as RequestInit)
      const upstream = await forwardProxy({ request, env: { PROXY_ALLOWED_ORIGINS: process.env.PROXY_ALLOWED_ORIGINS } })
      res.statusCode = upstream.status
      upstream.headers.forEach((value, key) => res.setHeader(key, value))
      res.end(Buffer.from(await upstream.arrayBuffer()))
    } catch (err: any) {
      res.statusCode = 502
      res.setHeader('Content-Type', 'application/json; charset=utf-8')
      res.end(JSON.stringify({ error: { message: err?.message || 'Proxy request failed' } }))
    }
  }

  const serve = (req: any, res: any, next: any) => {
    const rawUrl = (req.url || '').split('?')[0]
    if (!nimiManaged && rawUrl === '/api/proxy') {
      void handleProxy(req, res)
      return
    }
    let decoded: string
    try {
      decoded = decodeURIComponent(rawUrl)
    } catch {
      res.writeHead(400).end()
      return
    }
    const prefix = prefixes.find(p => p.endsWith('/') ? decoded.startsWith(p) : decoded === p)
    if (!prefix) return next()

    const assetRoot = path.join(rootDir, prefix.endsWith('/') ? prefix : '.')
    const file = path.join(rootDir, decoded)
    const isWithin = (dir: string, candidate: string) => {
      const relative = path.relative(dir, candidate)
      return relative !== '' && relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative)
    }
    let filePath: string
    try {
      if (!isWithin(assetRoot, file)) throw new Error('Invalid asset path')
      filePath = fs.realpathSync(file)
      if (!isWithin(fs.realpathSync(assetRoot), filePath) || !fs.statSync(filePath).isFile()) {
        throw new Error('Invalid asset file')
      }
    } catch {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' })
      res.end('Asset not found')
      return
    }
    const ext = path.extname(filePath).toLowerCase()
    res.setHeader('Content-Type', MIME[ext] || 'application/octet-stream')
    res.setHeader('Cache-Control', 'public, max-age=3600')
    fs.createReadStream(filePath).pipe(res)
  }

  return {
    name: 'local-assets-and-proxy-plugin',
    configureServer(server) {
      server.middlewares.use(serve)
    },
    configurePreviewServer(server) {
      server.middlewares.use(serve)
    },
  }
}

// 本地 ComfyUI 同源代理：浏览器请求 /comfy/* → ComfyUI（默认 Desktop 端口 8000）
// 这样无需修改 ComfyUI 的 --enable-cors-header 白名单。可用环境变量 COMFYUI_URL 指定其他地址。
const COMFYUI_URL = process.env.COMFYUI_URL || 'http://127.0.0.1:8000'
const comfyProxy = {
  '/comfy': {
    target: COMFYUI_URL,
    changeOrigin: true,
    ws: true,
    rewrite: (p: string) => p.replace(/^\/comfy/, '') || '/',
    configure: (proxy: any) => {
      // ComfyUI 对带 Origin 的跨源请求做校验，代理转发时去掉浏览器 Origin，按同源请求处理
      proxy.on('proxyReq', (proxyReq: any) => proxyReq.removeHeader('origin'))
      proxy.on('proxyReqWs', (proxyReq: any) => proxyReq.removeHeader('origin'))
    },
  },
}

export default defineConfig(({ command, mode }) => {
  const release = mode === 'web-release'
  const web = mode === 'nimi-web'
  const managed = web || release || mode === 'nimi'
  if (release && command !== 'build') {
    throw new Error('Hosted Web release configuration requires a build.')
  }
  if (web && command === 'serve' && process.env.NIMI_WEB_LOCAL_DEV !== '1') {
    throw new Error('Launch the Web renderer with pnpm exec nimi-app dev --platform web.')
  }
  const product: UserConfig = {
    cacheDir: `node_modules/.vite-${mode}`,
    publicDir: false,
    optimizeDeps: { entries: [web || release ? 'src/web/main.tsx' : 'src/main.tsx'] },
    plugins: [
      ...(managed ? [nimiAppVitePlugin({
        root: import.meta.dirname,
        ...(release ? { credentialMode: 'same-origin-cookie' as const, release: true } : {}),
      })] : []),
      ...(!release && !web ? [localAssetsAndProxyPlugin(managed)] : []),
      ...(managed ? [{
        name: 'pose-atlas-managed-entry',
        transformIndexHtml: { order: 'pre' as const, handler(html: string) {
          const clean = html.replace(/<script defer src="https:\/\/u\.authbox\.cn[^>]*><\/script>/g, '')
          return web || release ? clean.replace('/src/main.tsx', '/src/web/main.tsx') : clean
        } },
      }] : []),
      tanstackRouter({ target: 'react', autoCodeSplitting: true }),
      react(),
      tailwindcss(),
    ],
    resolve: {
      alias: { '@': path.resolve(import.meta.dirname, './src') },
    },
    build: {
      rolldownOptions: {
        output: {
          codeSplitting: {
            groups: [
              { name: 'react-vendor', test: /node_modules[\\/](react|react-dom|scheduler)[\\/]/ },
              { name: 'tanstack-vendor', test: /node_modules[\\/]@tanstack[\\/]/ },
              { name: 'ui-vendor', test: /node_modules[\\/](radix-ui|@radix-ui|lucide-react|sonner)[\\/]/ },
            ],
          },
        },
      },
    },
    server: {
      port: 5173,
      watch: { ignored: ['**/dist-electron/**', '**/dist/**', '**/.nimi/local/**'] },
      proxy: managed ? undefined : comfyProxy,
    },
    preview: {
      proxy: managed ? undefined : comfyProxy,
    },
  }
  return product
})
