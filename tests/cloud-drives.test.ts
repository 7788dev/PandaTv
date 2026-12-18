import { expect, test, vi } from 'vitest'
import { CustomRoutes, parseRoute, type CustomSource } from '../src/shared/custom-routes'
import { customLines, resolveCustomEpisode } from '../src/shared/custom-catalogue'
import { CLOUD_DRIVE_PROVIDERS, cloudDriveProvider, cloudLineAllowed, cloudOnlySource, type CloudDriveProvider, type CloudDriveState } from '../src/shared/cloud-drives'
import type { LocalSpiders } from '../src/shared/local-spiders'

const jar = 'https://box.example.org/plugin.jar'
const config = JSON.stringify({ spider: jar, sites: [
  { key: 'pan-config', name: '配置中心', api: 'csp_PanConfigGuard', type: 3, searchable: 0 },
  { key: 'cloud', name: '木偶4K', api: 'csp_AiNewMuOuGuard', type: 3 },
  { key: 'quark', name: '夸克网盘', api: 'csp_Quark', type: 3 },
  { key: 'baidu', name: '百度网盘', api: 'csp_Baidu', type: 3 },
  { key: 'normal', name: '普通秒播', api: 'csp_Direct', type: 3 },
] })

test('does not search logged-out drives; login and logout change only the selected repository and provider', async () => {
  let saved: string | null = null
  const accounts = new Map<string, Set<CloudDriveProvider>>()
  const states = (scope: string): CloudDriveState[] => CLOUD_DRIVE_PROVIDERS.map(provider => ({
    provider, name: provider, loggedIn: accounts.get(scope)?.has(provider) ?? false, browserLogin: true, credentialKind: 'Cookie',
  }))
  const configure = vi.fn(async (_sources: CustomSource[]) => {})
  const spiders: LocalSpiders = {
    run: async () => { throw Error('Unexpected spider execution') }, configure,
    cloudStates: async scopes => Object.fromEntries(scopes.map(scope => [scope, states(scope)])),
    cloudAction: async (scope, specs, provider, action) => {
      expect(specs).toEqual(action === 'logout' ? [] : [{ url: jar, md5: '' }])
      const next = accounts.get(scope) ?? new Set()
      if (action === 'save') next.add(provider)
      if (action === 'logout') next.delete(provider)
      accounts.set(scope, next)
    },
  }
  const routes = new CustomRoutes({ read: () => saved, write: value => { saved = value } }, async () => { throw Error('Unexpected network') }, spiders)
  const { routes: [a] } = await routes.add('A', config)
  const { routes: [, b] } = await routes.add('B', config.replace('csp_Direct', 'csp_Other'))
  await routes.setEnabled(a!.id, true)
  await routes.setEnabled(b!.id, true)
  const initial = await routes.pool()
  expect(initial.sources.map(source => source.name)).toEqual(['普通秒播', '普通秒播'])
  expect(configure.mock.calls[0]![0].some(source => source.api === 'csp_PanConfigGuard')).toBe(true)
  await routes.saveCloudDrive(a!.id, 'quark', 'test-login')
  expect(initial.signal.aborted).toBe(true)
  const pool = await routes.pool()
  expect(pool.sources.map(source => source.name)).toEqual(['木偶4K', '夸克网盘', '普通秒播', '普通秒播'])
  expect((await routes.cloudDrives(a!.id)).filter(state => state.loggedIn).map(state => state.provider)).toEqual(['quark'])
  expect((await routes.cloudDrives(b!.id)).every(state => !state.loggedIn)).toBe(true)
  expect(saved).not.toContain('test-login')
  const cloud = pool.sources.find(source => source.name === '木偶4K')!
  const row = { vod_id: '1', vod_play_from: '夸克原画$$$百度原画', vod_play_url: '第1集$quark-1$$$第1集$baidu-1' }
  expect(customLines(cloud, row).map(line => line.name)).toEqual(['夸克原画'])
  await expect(resolveCustomEpisode(cloud, { title: '第1集', number: 1, url: 'baidu-1', format: 'hls', routePlay: { flag: '百度原画', entry: 'baidu-1' } },
    async () => { throw Error('must not request') }, undefined, spiders)).rejects.toThrow('请先登录')
  await routes.logoutCloudDrive(a!.id, 'quark')
  expect(pool.signal.aborted).toBe(true)
  expect((await routes.pool()).sources.map(source => source.name)).toEqual(['普通秒播', '普通秒播'])
  const restored = new CustomRoutes({ read: () => saved, write: () => {} }, async () => { throw Error('Unexpected network') }, spiders)
  expect((await restored.pool()).sources.every(source => source.custom.searchable !== false)).toBe(true)
})

test('recognizes individual provider flags without classifying ordinary 4K, Emby or Alist sources as drives', () => {
  expect(CLOUD_DRIVE_PROVIDERS.map(provider => cloudDriveProvider(provider === 'pan115' ? '115原画' : provider === 'pan123' ? '123云盘' : provider === 'mobile' ? '移动云盘' : provider))).toEqual([...CLOUD_DRIVE_PROVIDERS])
  for (const name of ['小枫4K秒播', 'Emby4K', 'Alist DIY']) expect(cloudOnlySource({ name, api: 'csp_Direct' })).toBe(false)
  expect(cloudLineAllowed({ name: '普通秒播', episodes: [{ title: '第115集', number: 115, url: 'https://media.example.org/115.mp4', format: 'mp4' }] }, [])).toBe(true)
  expect(cloudLineAllowed({ name: '普通秒播', episodes: [{ title: '第1集', number: 1, url: 'https://cdn115.example.org/1.mp4', format: 'mp4' }] }, [])).toBe(true)
  expect(cloudLineAllowed({ name: '普通', episodes: [{ title: '第1集', number: 1, url: 'https://pan.baidu.com/s/share', format: 'mp4' }] }, ['quark'])).toBe(false)
})

test('a stored account cannot admit a drive that the current plugin does not support', async () => {
  const spiders: LocalSpiders = {
    run: async () => { throw Error('Unsupported drive must not be searched') },
    cloudStates: async scopes => Object.fromEntries(scopes.map(scope => [scope, [{
      provider: 'quark', name: '夸克网盘', loggedIn: true, supported: false, browserLogin: true, credentialKind: 'Cookie',
    }]])),
  }
  const routes = new CustomRoutes({ read: () => null, write: () => {} }, async () => { throw Error('Unexpected network') }, spiders)
  const { routes: [route] } = await routes.add('Unsupported drive', config)
  await routes.setEnabled(route!.id, true)
  expect((await routes.pool()).sources.map(source => source.name)).toEqual(['普通秒播'])
})

test('retains a non-searchable config center across route persistence for account synchronization', () => {
  const parsed = parseRoute(config, 'scope')
  expect(parsed.sources.find(source => /PanConfig/.test(source.api))?.custom.searchable).toBe(false)
})
