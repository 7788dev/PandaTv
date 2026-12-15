import './compat'
import '@fontsource-variable/inter'
import './styles.css'

let root: import('react-dom/client').Root | undefined
let failed = false

function showBootError(error: unknown) {
  if (failed) return
  failed = true
  root?.unmount()
  root = undefined
  const container = document.getElementById('root')
  if (!container) return
  const panel = document.createElement('section')
  panel.className = 'mobile-boot'
  panel.setAttribute('role', 'alert')
  const title = document.createElement('h1')
  title.textContent = 'Panda 启动失败'
  const message = document.createElement('p')
  message.textContent = '应用界面未能加载，请重试。'
  const detail = document.createElement('p')
  detail.textContent = error instanceof Error ? error.message.slice(0, 300) : '页面初始化失败'
  const retry = document.createElement('button')
  retry.type = 'button'
  retry.textContent = '重试'
  retry.addEventListener('click', () => location.reload())
  for (const node of [title, message, detail, retry]) panel.appendChild(node)
  container.textContent = ''
  container.appendChild(panel)
}

async function boot() {
  if (typeof window.ResizeObserver === 'undefined') {
    window.ResizeObserver = (await import('resize-observer-polyfill')).default
  }
  // Keep initialization failures inside this promise, including failed module evaluation.
  const [{ StrictMode, createElement }, { createRoot }, { App }, { installMobileBridge }] = await Promise.all([
    import('react'), import('react-dom/client'), import('../renderer/App'), import('./bridge'),
  ])
  await installMobileBridge()
  root = createRoot(document.getElementById('root')!, {
    onUncaughtError: error => { queueMicrotask(() => showBootError(error)) },
  })
  root.render(createElement(StrictMode, null, createElement(App)))
}

void boot().catch(showBootError)
