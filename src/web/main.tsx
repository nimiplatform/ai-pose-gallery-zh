import { createRoot } from 'react-dom/client'
import { initI18n } from '@/i18n'
import { WebGallery } from './workspace'
import '../index.css'
import './gallery.css'

document.documentElement.dataset.nimiScheme = 'light'
const root = createRoot(document.getElementById('root')!)
let active = true
void initI18n().finally(() => {
  if (active) root.render(<WebGallery />)
})
import.meta.hot?.dispose(() => {
  active = false
  root.unmount()
})
