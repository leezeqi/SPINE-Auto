import { IDRAW_IMAGE_MODELS, IDRAW_OU_OPTIONS } from '../../src/domain/api-settings/idrawImageCatalog.ts';

export const IDRAW_API_PREFIX = '/api/idraw';
export const IDRAW_MAX_BODY_BYTES = 16 * 1024;

function projectCatalogModels() {
  return IDRAW_IMAGE_MODELS.map((model) => ({
    remoteModelId: model.remoteModelId,
    displayName: model.displayName,
    shortName: model.shortName,
    family: model.family,
    payloadKey: model.payloadKey,
    maxReferenceCount: model.maxReferenceCount,
    resolutions: [...model.resolutions],
    qualities: [...model.qualities],
    ready: model.ready,
    ...(model.pendingNote ? { pendingNote: model.pendingNote } : {}),
  }));
}

export function createIdrawHost({ idrawClient, log = () => {} }) {
  async function dispatch({ method, pathname, body, searchParams }) {
    if (!pathname.startsWith(IDRAW_API_PREFIX)) return { handled: false };
    const route = pathname.slice(IDRAW_API_PREFIX.length);
    try {
      if (method === 'GET' && route === '/status') {
        const status = idrawClient.getStatus();
        return {
          handled: true,
          status: 200,
          body: {
            schemaVersion: 'idraw-status-1',
            ok: true,
            ...status,
            ouOptions: IDRAW_OU_OPTIONS,
            models: projectCatalogModels(),
          },
        };
      }
      if (method === 'POST' && route === '/login') {
        if (!body || typeof body !== 'object' || Array.isArray(body)) {
          return { handled: true, status: 400, body: { error: { code: 'PROVIDER_IDRAW_LOGIN_FIELDS', message: '登录参数格式不正确。' } } };
        }
        const allowed = ['account', 'password', 'ou'];
        const keys = Object.keys(body);
        if (keys.some((key) => !allowed.includes(key))) {
          return { handled: true, status: 400, body: { error: { code: 'REQUEST_FIELDS_INVALID', message: '登录请求包含无效字段。' } } };
        }
        const status = await idrawClient.login({
          account: body.account,
          password: body.password,
          ou: body.ou ?? '',
        });
        return {
          handled: true,
          status: 200,
          body: {
            schemaVersion: 'idraw-status-1',
            ok: true,
            ...status,
            ouOptions: IDRAW_OU_OPTIONS,
            models: projectCatalogModels(),
          },
        };
      }
      if (method === 'POST' && route === '/logout') {
        if (body && typeof body === 'object' && !Array.isArray(body) && Object.keys(body).length > 0) {
          return { handled: true, status: 400, body: { error: { code: 'REQUEST_FIELDS_INVALID', message: '退出请求不需要附加字段。' } } };
        }
        const status = idrawClient.logout();
        return {
          handled: true,
          status: 200,
          body: {
            schemaVersion: 'idraw-status-1',
            ok: true,
            ...status,
            ouOptions: IDRAW_OU_OPTIONS,
            models: projectCatalogModels(),
          },
        };
      }
      if (method === 'GET' && route === '/desc') {
        const family = searchParams?.get('family') ?? '';
        const action = searchParams?.get('action') ?? undefined;
        const data = await idrawClient.fetchModelDesc({ family, action });
        return {
          handled: true,
          status: 200,
          body: {
            schemaVersion: 'idraw-desc-1',
            ok: true,
            family,
            ...(action !== undefined ? { action } : {}),
            data,
          },
        };
      }
      return { handled: true, status: 404, body: { error: { code: 'IDRAW_ROUTE_NOT_FOUND' } } };
    } catch (error) {
      const code = typeof error?.code === 'string' && /^PROVIDER_IDRAW_[A-Z0-9_]+$/u.test(error.code)
        ? error.code
        : 'PROVIDER_IDRAW_INTERNAL';
      const statusCode = Number.isInteger(error?.statusCode) ? error.statusCode : 502;
      const message = typeof error?.message === 'string' && error.message.trim()
        ? error.message.slice(0, 240)
        : '小绘服务请求失败。';
      log({ event: 'idraw-host-error', route, code, statusCode });
      return {
        handled: true,
        status: statusCode,
        body: { error: { code, message } },
      };
    }
  }

  return { dispatch };
}
