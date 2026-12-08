import { initNimiDesktopShell } from '@/nimi/runtime'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createHashHistory, createRouter, RouterProvider } from '@tanstack/react-router'
import { startGalleryProvider } from '@/nimi/gallery-provider'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { ThemeProvider } from '@/components/theme/ThemeProvider'
import { initI18n } from '@/i18n'
import { StudioProvider } from '@/store/studioStore'
import { routeTree } from './routeTree.gen'
import './index.css'
import './notifications.css'

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: Infinity,
      retry: 1,
      refetchOnWindowFocus: false,
    },
  },
})

const router = createRouter({
  routeTree,
  ...(location.protocol === 'atlas:' ? { history: createHashHistory() } : {}),
  context: { queryClient },
  defaultPreload: 'intent',
  defaultPreloadStaleTime: 0,
  scrollRestoration: true,
})

declare module '@tanstack/react-router' {
  interface Register {
    router: typeof router
  }
  interface StaticDataRouteOption {
    title?: string
  }
}

function Gallery() {
  return <ThemeProvider>
    <QueryClientProvider client={queryClient}>
      <StudioProvider>
        <RouterProvider router={router} />
      </StudioProvider>
    </QueryClientProvider>
  </ThemeProvider>
}

// 默认中文无需等待；选择了英文 / 泰文时先加载对应文案再渲染
initNimiDesktopShell()
startGalleryProvider()
const root = createRoot(document.getElementById('root')!)
void initI18n().finally(() => root.render(
  <StrictMode><Gallery /></StrictMode>
))
