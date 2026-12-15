import nock from 'nock'
import { delayedReply } from '../nock-helpers.js'
import { CommercetoolsAuth, Region } from '../../lib/index.js'
import { CommercetoolsGrantResponse } from '../../lib/auth/types.js'
import FakeTimers, { Clock } from '@sinonjs/fake-timers'

/**
 * Tracks the currently-installed clock for the active test so that
 * {@link afterEach} can guarantee teardown, even if a test throws/times out
 * before reaching its `clock.uninstall()` call. Without this, a single
 * failing test would leave the global clock installed and every subsequent
 * test would fail with `Can't install fake timers twice`.
 */
let activeClock: Clock | null = null

/**
 * Installs `@sinonjs/fake-timers` with a restricted `toFake` list.
 *
 * From v12 onwards the package's default `toFake` list expanded to include
 * `setImmediate`, `queueMicrotask` and `process.nextTick`. Faking those
 * APIs deadlocks nock/axios (which schedule request handling on micro-tasks
 * and `process.nextTick`), so we limit faking to just the timer APIs and
 * `Date` that these tests actually need.
 */
function installClock(now: Date): Clock {
  if (activeClock) {
    activeClock.uninstall()
    activeClock = null
  }
  const clock = FakeTimers.install({
    now,
    toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'],
  })
  activeClock = clock
  return clock
}

const defaultConfig = {
  projectKey: 'test-project-key',
  clientId: 'test-client-id',
  clientSecret: 'test-client-secret',
  region: Region.NORTH_AMERICA_AWS,
  clientScopes: ['defaultClientScope1'],
}

const defaultClientGrantResponse: CommercetoolsGrantResponse = {
  access_token: 'test-access-token',
  scope: 'scope1:test-project-key scope2:test-project-key scope3:test-project-key customer_id:123456',
  expires_in: 172800,
}

const defaultResponseToken: CommercetoolsGrantResponse = {
  access_token: 'test-access-token',
  refresh_token: 'test-refresh-token',
  scope: 'scope1:test-project-key scope2:test-project-key scope3:test-project-key customer_id:123456',
  expires_in: 172800,
}

function nockGetClientGrant(body = ''): nock.Scope {
  return nock('https://auth.us-east-2.aws.commercetools.com', {
    encodedQueryParams: true,
  })
    .post('/oauth/token', body || 'grant_type=client_credentials&scope=defaultClientScope1%3Atest-project-key')
    .reply(200, defaultClientGrantResponse)
}

describe('CommercetoolsAuth', () => {
  // Defensive teardown: if a test installs a fake clock and throws/times out
  // before reaching its own `clock.uninstall()`, this guarantees the global
  // clock is restored so subsequent tests don't fail with
  // "Can't install fake timers twice on the same global object".
  afterEach(() => {
    if (activeClock) {
      try {
        activeClock.uninstall()
      } catch {
        // already uninstalled by the test itself — that's fine
      }
      activeClock = null
    }
  })

  describe('constructor', () => {
    it('should not throw if `clientScopes` is an empty array', () => {
      expect(() => {
        new CommercetoolsAuth({ ...defaultConfig, clientScopes: [] })
      }).not.toThrow()
    })

    it('should not throw if `clientScopes` is undefined on the config object', () => {
      // eslint-disable-next-line @typescript-eslint/no-unused-vars
      const { clientScopes: _omitted, ...configWithoutScopes } = defaultConfig
      expect(() => {
        new CommercetoolsAuth(configWithoutScopes as any)
      }).not.toThrow()
    })

    it('should use the expected defaults for optional config properties', () => {
      const auth = new CommercetoolsAuth(defaultConfig)
      expect((auth as any).config).toMatchObject({
        clientId: 'test-client-id',
        clientSecret: 'test-client-secret',
        projectKey: 'test-project-key',
        refreshIfWithinSecs: 1800,
        region: 'north_america_aws',
        clientScopes: ['defaultClientScope1'],
      })
    })

    it('should override the config defaults when config options are explicitly passed in', () => {
      const auth = new CommercetoolsAuth({
        ...defaultConfig,
        refreshIfWithinSecs: 2500,
      })
      expect((auth as any).config).toMatchObject({
        clientId: 'test-client-id',
        clientSecret: 'test-client-secret',
        projectKey: 'test-project-key',
        refreshIfWithinSecs: 2500,
        region: 'north_america_aws',
        clientScopes: ['defaultClientScope1'],
      })
    })

    it('should set the customer and client scopes on the config when passed in', () => {
      const auth = new CommercetoolsAuth({
        ...defaultConfig,
        customerScopes: ['scope1', 'scope2'],
        clientScopes: ['scope3', 'scope4'],
      })
      expect((auth as any).config).toMatchObject({
        clientId: 'test-client-id',
        clientSecret: 'test-client-secret',
        projectKey: 'test-project-key',
        refreshIfWithinSecs: 1800,
        region: 'north_america_aws',
        customerScopes: ['scope1', 'scope2'],
        clientScopes: ['scope3', 'scope4'],
      })
    })

    it('should allow custom auth endpoint to be configured', () => {
      const auth = new CommercetoolsAuth({
        ...defaultConfig,
        authUrl: 'http://localhost:4000/auth',
      })
      expect((auth as any).api.endpoints.auth).toBe('http://localhost:4000/auth')
    })

    it('should use region-based endpoint when custom authUrl is not provided', () => {
      const auth = new CommercetoolsAuth(defaultConfig)
      expect((auth as any).api.endpoints.auth).toBe('https://auth.us-east-2.aws.commercetools.com')
    })

    it('should allow both custom auth and api endpoints to be configured', () => {
      const auth = new CommercetoolsAuth({
        ...defaultConfig,
        authUrl: 'http://localhost:4000/auth',
        apiUrl: 'http://localhost:4000/api',
      })
      expect((auth as any).api.endpoints.auth).toBe('http://localhost:4000/auth')
      expect((auth as any).api.endpoints.api).toBe('http://localhost:4000/api')
    })
  })

  describe('getClientGrant', () => {
    it('should directly make a request to get a new grant when no grant is cached', async () => {
      const clock = installClock(new Date('2020-01-01T09:35:23.000'))
      const auth = new CommercetoolsAuth(defaultConfig)
      const scope = nockGetClientGrant()

      const token = await auth.getClientGrant()

      scope.isDone()
      expect(token).toEqual({
        accessToken: 'test-access-token',
        scopes: ['scope1', 'scope2', 'scope3'],
        expiresIn: 172800,
        expiresAt: new Date('2020-01-03T09:35:23.000'),
        customerId: '123456',
      })
      clock.uninstall()
    })

    it('should use the configured client scopes when making a request', async () => {
      const clock = installClock(new Date('2020-01-01T09:35:23.000'))
      const auth = new CommercetoolsAuth({
        ...defaultConfig,
        clientScopes: ['test-scope1', 'test-scope2'],
      })
      const scope = nockGetClientGrant(
        'grant_type=client_credentials&scope=test-scope1%3Atest-project-key+test-scope2%3Atest-project-key',
      )

      const token = await auth.getClientGrant()

      scope.isDone()
      expect(token).toEqual({
        accessToken: 'test-access-token',
        scopes: ['scope1', 'scope2', 'scope3'],
        expiresIn: 172800,
        expiresAt: new Date(1578044123000),
        customerId: '123456',
      })
      clock.uninstall()
    })

    it('should send no scope parameter when `clientScopes` is undefined on the config', async () => {
      const clock = installClock(new Date('2020-01-01T09:35:23.000'))
      // eslint-disable-next-line @typescript-eslint/no-unused-vars
      const { clientScopes: _omitted, ...configWithoutScopes } = defaultConfig
      const auth = new CommercetoolsAuth(configWithoutScopes as any)
      const scope = nockGetClientGrant('grant_type=client_credentials')

      const token = await auth.getClientGrant()

      scope.isDone()
      expect(token).toEqual({
        accessToken: 'test-access-token',
        scopes: ['scope1', 'scope2', 'scope3'],
        expiresIn: 172800,
        expiresAt: new Date('2020-01-03T09:35:23.000'),
        customerId: '123456',
      })
      clock.uninstall()
    })

    it('should send no scope parameter when `clientScopes` is an empty array on the config', async () => {
      const clock = installClock(new Date('2020-01-01T09:35:23.000'))
      const auth = new CommercetoolsAuth({ ...defaultConfig, clientScopes: [] })
      const scope = nockGetClientGrant('grant_type=client_credentials')

      const token = await auth.getClientGrant()

      scope.isDone()
      expect(token).toEqual({
        accessToken: 'test-access-token',
        scopes: ['scope1', 'scope2', 'scope3'],
        expiresIn: 172800,
        expiresAt: new Date('2020-01-03T09:35:23.000'),
        customerId: '123456',
      })
      clock.uninstall()
    })

    it('should return the cached grant if it has not expired', async () => {
      const clock = installClock(new Date('2020-01-01T09:35:23.000'))
      const auth = new CommercetoolsAuth(defaultConfig)
      const scope = nockGetClientGrant()
      await auth.getClientGrant()
      // Set the date/time ahead by 1 day
      clock.setSystemTime(new Date('2020-01-02T09:35:23.000'))

      const token = await auth.getClientGrant()

      scope.isDone()
      expect(token).toEqual({
        accessToken: 'test-access-token',
        scopes: ['scope1', 'scope2', 'scope3'],
        expiresIn: 172800,
        expiresAt: new Date(1578044123000),
        customerId: '123456',
      })
      clock.uninstall()
    })

    it('should use custom auth endpoint when making requests', async () => {
      const clock = installClock(new Date('2020-01-01T09:35:23.000'))
      const customAuthUrl = 'http://localhost:4000'
      const auth = new CommercetoolsAuth({
        ...defaultConfig,
        authUrl: customAuthUrl,
      })
      const scope = nock(customAuthUrl, {
        encodedQueryParams: true,
      })
        .post('/oauth/token', 'grant_type=client_credentials&scope=defaultClientScope1%3Atest-project-key')
        .reply(200, defaultClientGrantResponse)

      const token = await auth.getClientGrant()

      scope.isDone()
      expect(token).toEqual({
        accessToken: 'test-access-token',
        scopes: ['scope1', 'scope2', 'scope3'],
        expiresIn: 172800,
        expiresAt: new Date('2020-01-03T09:35:23.000'),
        customerId: '123456',
      })
      clock.uninstall()
    })

    it('should wait on a single promise when two requests are made at the same time', async () => {
      const clock = installClock(new Date('2020-01-01T09:35:23.000'))
      const auth = new CommercetoolsAuth(defaultConfig)
      const scope1 = nockGetClientGrant()

      const [token1, token2] = await Promise.all([auth.getClientGrant(), auth.getClientGrant()])

      scope1.isDone()
      expect(token1).toEqual({
        accessToken: 'test-access-token',
        scopes: ['scope1', 'scope2', 'scope3'],
        expiresIn: 172800,
        expiresAt: new Date(1578044123000),
        customerId: '123456',
      })
      expect(token2).toEqual({
        accessToken: 'test-access-token',
        scopes: ['scope1', 'scope2', 'scope3'],
        expiresIn: 172800,
        expiresAt: new Date(1578044123000),
        customerId: '123456',
      })
      clock.uninstall()
    })
  })

  describe('refreshCustomerGrant', () => {
    it('should request a client grant before making the refresh customer access token request, if no cached client grant exists', async () => {
      const auth = new CommercetoolsAuth({ ...defaultConfig, refreshIfWithinSecs: 3600 })
      const clock = installClock(new Date('2020-01-06T12:15:17.000Z'))
      // Resolving the client grant request
      const scope1 = nockGetClientGrant()
      // Resolving the customer refresh token request
      const scope2 = nock('https://auth.us-east-2.aws.commercetools.com', {
        encodedQueryParams: true,
      })
        .post('/oauth/token', `grant_type=refresh_token&refresh_token=customer-refresh-token`)
        .reply(200, {
          access_token: 'test-customer-access-token',
          expires_in: 1234567,
          scope: `customer-test-scope1:${defaultConfig.projectKey} customer-test-scope2:${defaultConfig.projectKey}`,
        })

      const customerToken = await auth.refreshCustomerGrant('customer-refresh-token')

      scope1.isDone()
      scope2.isDone()
      expect(customerToken).toEqual({
        accessToken: 'test-customer-access-token',
        refreshToken: 'customer-refresh-token',
        expiresIn: 1234567,
        expiresAt: new Date('2020-01-20T19:11:24.000Z'),
        scopes: [`customer-test-scope1`, `customer-test-scope2`],
      })
      clock.uninstall()
    })

    it('should immediately make the refresh customer access token request if a cached client grant exists', async () => {
      const auth = new CommercetoolsAuth({ ...defaultConfig, refreshIfWithinSecs: 3600 })
      const clock = installClock(new Date('2020-01-06T12:15:17.000Z'))
      const scope1 = nockGetClientGrant()
      await auth.getClientGrant()
      const scope2 = nock('https://auth.us-east-2.aws.commercetools.com', {
        encodedQueryParams: true,
      })
        .post('/oauth/token', `grant_type=refresh_token&refresh_token=customer-refresh-token`)
        .reply(200, {
          access_token: 'test-customer-access-token',
          expires_in: 1234567,
          scope: `customer-test-scope1:${defaultConfig.projectKey} customer-test-scope2:${defaultConfig.projectKey}`,
        })

      const customerToken = await auth.refreshCustomerGrant('customer-refresh-token')

      scope1.isDone()
      scope2.isDone()
      expect(customerToken).toEqual({
        accessToken: 'test-customer-access-token',
        refreshToken: 'customer-refresh-token',
        expiresIn: 1234567,
        expiresAt: new Date('2020-01-20T19:11:24.000Z'),
        scopes: [`customer-test-scope1`, `customer-test-scope2`],
      })
      clock.uninstall()
    })
  })

  describe('login', () => {
    describe('cached client grant does not exist', () => {
      it('should request a client grant before making the login request', async () => {
        const auth = new CommercetoolsAuth({ ...defaultConfig, refreshIfWithinSecs: 3600 })
        const clock = installClock(new Date('2020-01-06T12:15:17.000Z'))
        // Resolving the client grant request
        const scope1 = nockGetClientGrant()
        // Resolving the customer access token request for the login request
        const scope2 = nock('https://auth.us-east-2.aws.commercetools.com', {
          encodedQueryParams: true,
        })
          .post(
            '/oauth/test-project-key/customers/token',
            'username=testUsername&password=testPassword&grant_type=password&scope=scope1%3Atest-project-key',
          )
          .reply(200, {
            access_token: 'test-customer-access-token',
            refresh_token: 'test-customer-refresh-token',
            expires_in: 1234567,
            scope: `customer-test-scope1:${defaultConfig.projectKey} customer-test-scope2:${defaultConfig.projectKey}`,
          })

        const customerToken = await auth.login({
          username: 'testUsername',
          password: 'testPassword',
          scopes: ['scope1'],
        })

        scope1.isDone()
        scope2.isDone()
        expect(customerToken).toEqual({
          accessToken: 'test-customer-access-token',
          refreshToken: 'test-customer-refresh-token',
          expiresIn: 1234567,
          expiresAt: new Date('2020-01-20T19:11:24.000Z'),
          scopes: [`customer-test-scope1`, `customer-test-scope2`],
        })
        clock.uninstall()
      })
    })

    describe('cached client grant exists', () => {
      it('should immediately make the login request', async () => {
        const clock = installClock(new Date('2020-01-06T12:15:17.000Z'))
        // Resolving the client grant request
        const scope1 = nockGetClientGrant()
        const auth = new CommercetoolsAuth(defaultConfig)
        await auth.getClientGrant()
        // Resolving the customer access token request for the login request
        const scope2 = nock('https://auth.us-east-2.aws.commercetools.com', {
          encodedQueryParams: true,
        })
          .post(
            '/oauth/test-project-key/customers/token',
            'username=testUsername&password=testPassword&grant_type=password&scope=scope1%3Atest-project-key',
          )
          .reply(200, {
            access_token: 'test-customer-access-token',
            refresh_token: 'test-customer-refresh-token',
            expires_in: 1234567,
            scope: `customer-test-scope1:${defaultConfig.projectKey} customer-test-scope2:${defaultConfig.projectKey}`,
          })

        const customerToken = await auth.login({
          username: 'testUsername',
          password: 'testPassword',
          scopes: ['scope1'],
        })

        scope1.isDone()
        scope2.isDone()
        expect(customerToken).toEqual({
          accessToken: 'test-customer-access-token',
          refreshToken: 'test-customer-refresh-token',
          expiresIn: 1234567,
          expiresAt: new Date('2020-01-20T19:11:24.000Z'),
          scopes: [`customer-test-scope1`, `customer-test-scope2`],
        })
        clock.uninstall()
      })

      it('should throw an error if no customer scopes have been defined', async () => {
        const auth = new CommercetoolsAuth(defaultConfig)
        await expect(
          auth.login({
            username: 'testUsername',
            password: 'testPassword',
          }),
        ).rejects.toThrowError(
          'Customer scopes must be set on either the `options` parameter ' +
            'of this `login` method, or on the `customerScopes` property of the ' +
            '`CommercetoolsAuth` constructor',
        )
      })

      it('should use the customer scopes on the config if none passed in', async () => {
        const clock = installClock(new Date('2020-01-06T12:15:17.000Z'))
        const auth = new CommercetoolsAuth({
          ...defaultConfig,
          customerScopes: ['configuredScope1'],
        })
        const scope1 = nockGetClientGrant()
        await auth.getClientGrant()
        const scope2 = nock('https://auth.us-east-2.aws.commercetools.com', {
          encodedQueryParams: true,
        })
          .post(
            '/oauth/test-project-key/customers/token',
            'username=testUsername&password=testPassword&grant_type=password&scope=configuredScope1%3Atest-project-key',
          )
          .reply(200, {
            access_token: 'test-customer-access-token',
            refresh_token: 'test-customer-refresh-token',
            expires_in: 1234567,
            scope: `customer-test-scope1:${defaultConfig.projectKey} customer-test-scope2:${defaultConfig.projectKey}`,
          })

        const customerToken = await auth.login({
          username: 'testUsername',
          password: 'testPassword',
        })

        scope1.isDone()
        scope2.isDone()
        expect(customerToken).toEqual({
          accessToken: 'test-customer-access-token',
          refreshToken: 'test-customer-refresh-token',
          expiresIn: 1234567,
          expiresAt: new Date('2020-01-20T19:11:24.000Z'),
          scopes: [`customer-test-scope1`, `customer-test-scope2`],
        })
        clock.uninstall()
      })
    })
  })

  describe('getAnonymousGrant', () => {
    describe('cached client grant does not exist', () => {
      it('should request a client grant before making the anonymous customer request', async () => {
        const auth = new CommercetoolsAuth(defaultConfig)
        const clock = installClock(new Date('2020-01-06T12:15:17.000Z'))
        // Resolving the client grant request
        const scope1 = nockGetClientGrant()
        // Resolving the customer access token request for the login request
        const scope2 = nock('https://auth.us-east-2.aws.commercetools.com', {
          encodedQueryParams: true,
        })
          .post(
            '/oauth/test-project-key/anonymous/token',
            'grant_type=client_credentials&scope=anonymousScope1%3Atest-project-key',
          )
          .reply(200, {
            access_token: 'test-customer-access-token',
            refresh_token: 'test-customer-refresh-token',
            expires_in: 1234567,
            scope: `customer-test-scope1:${defaultConfig.projectKey} customer-test-scope2:${defaultConfig.projectKey}`,
          })

        const customerToken = await auth.getAnonymousGrant({
          scopes: ['anonymousScope1'],
        })

        scope1.isDone()
        scope2.isDone()
        expect(customerToken).toEqual({
          accessToken: 'test-customer-access-token',
          refreshToken: 'test-customer-refresh-token',
          expiresIn: 1234567,
          expiresAt: new Date('2020-01-20T19:11:24.000Z'),
          scopes: [`customer-test-scope1`, `customer-test-scope2`],
        })
        clock.uninstall()
      })
    })

    describe('cached client grant exists', () => {
      it('should immediately make the anonymous customer request', async () => {
        const clock = installClock(new Date('2020-01-06T12:15:17.000Z'))
        const auth = new CommercetoolsAuth(defaultConfig)
        // Resolving the client grant request
        const scope1 = nockGetClientGrant()
        await auth.getClientGrant()
        const scope2 = nock('https://auth.us-east-2.aws.commercetools.com', {
          encodedQueryParams: true,
        })
          .post(
            '/oauth/test-project-key/anonymous/token',
            'grant_type=client_credentials&scope=anonymousScope1%3Atest-project-key',
          )
          .reply(200, {
            access_token: 'test-customer-access-token',
            refresh_token: 'test-customer-refresh-token',
            expires_in: 1234567,
            scope: `customer-test-scope1:${defaultConfig.projectKey} customer-test-scope2:${defaultConfig.projectKey}`,
          })

        const customerToken = await auth.getAnonymousGrant({
          scopes: ['anonymousScope1'],
        })

        scope1.isDone()
        scope2.isDone()
        expect(customerToken).toEqual({
          accessToken: 'test-customer-access-token',
          refreshToken: 'test-customer-refresh-token',
          expiresIn: 1234567,
          expiresAt: new Date('2020-01-20T19:11:24.000Z'),
          scopes: [`customer-test-scope1`, `customer-test-scope2`],
        })
        clock.uninstall()
      })

      it('should throw an error if no customer scopes have been defined', async () => {
        const auth = new CommercetoolsAuth(defaultConfig)
        await expect(auth.getAnonymousGrant()).rejects.toThrowError(
          'Customer scopes must be set on either the `options` parameter ' +
            'of this `login` method, or on the `customerScopes` property of the ' +
            '`CommercetoolsAuth` constructor',
        )
      })

      it('should use the customer scopes on the config if none passed in', async () => {
        const clock = installClock(new Date('2020-01-06T12:15:17.000Z'))
        const auth = new CommercetoolsAuth({
          ...defaultConfig,
          customerScopes: ['configuredScope1'],
        })
        // Resolving the client grant request
        const scope1 = nockGetClientGrant()
        await auth.getClientGrant()
        // Resolving the customer access token request for the anonymous customer request
        const scope2 = nock('https://auth.us-east-2.aws.commercetools.com', {
          encodedQueryParams: true,
        })
          .post(
            '/oauth/test-project-key/anonymous/token',
            'grant_type=client_credentials&scope=configuredScope1%3Atest-project-key',
          )
          .reply(200, {
            access_token: 'test-customer-access-token',
            refresh_token: 'test-customer-refresh-token',
            expires_in: 1234567,
            scope: `customer-test-scope1:${defaultConfig.projectKey} customer-test-scope2:${defaultConfig.projectKey}`,
          })

        const customerToken = await auth.getAnonymousGrant()

        scope1.isDone()
        scope2.isDone()
        expect(customerToken).toEqual({
          accessToken: 'test-customer-access-token',
          refreshToken: 'test-customer-refresh-token',
          expiresIn: 1234567,
          expiresAt: new Date('2020-01-20T19:11:24.000Z'),
          scopes: [`customer-test-scope1`, `customer-test-scope2`],
        })
        clock.uninstall()
      })

      it('should pass across the anonymous id if specified in the config', async () => {
        const clock = installClock(new Date('2020-01-06T12:15:17.000Z'))
        const auth = new CommercetoolsAuth({ ...defaultConfig })
        // Resolving the client grant request
        const scope1 = nockGetClientGrant()
        await auth.getClientGrant()
        // Resolving the customer access token request for the anonymous customer request
        const scope2 = nock('https://auth.us-east-2.aws.commercetools.com', {
          encodedQueryParams: true,
        })
          .post(
            '/oauth/test-project-key/anonymous/token',
            'grant_type=client_credentials&scope=test1%3Atest-project-key&anonymous_id=myAnonId',
          )
          .reply(200, {
            access_token: 'test-customer-access-token',
            refresh_token: 'test-customer-refresh-token',
            expires_in: 1234567,
            scope: `customer-test-scope1:${defaultConfig.projectKey}`,
          })

        const customerToken = await auth.getAnonymousGrant({
          anonymousId: 'myAnonId',
          scopes: ['test1'],
        })

        scope1.isDone()
        scope2.isDone()
        expect(customerToken).toEqual({
          accessToken: 'test-customer-access-token',
          refreshToken: 'test-customer-refresh-token',
          expiresIn: 1234567,
          expiresAt: new Date('2020-01-20T19:11:24.000Z'),
          scopes: [`customer-test-scope1`],
        })
        clock.uninstall()
      })
    })
  })

  describe('logout', () => {
    it('should make a call to revoke the given token', async () => {
      const auth = new CommercetoolsAuth(defaultConfig)
      const scope1 = nock('https://auth.us-east-2.aws.commercetools.com')
        .post('/oauth/token/revoke', `token=my-access-token&token_type_hint=access_token`)
        .reply(200, {})
      const scope2 = nock('https://auth.us-east-2.aws.commercetools.com')
        .post('/oauth/token/revoke', `token=my-refresh-token&token_type_hint=refresh_token`)
        .reply(200, {})

      await expect(auth.logout({ accessToken: 'my-access-token', refreshToken: 'my-refresh-token' })).resolves.toBe(
        undefined,
      )
      scope1.isDone()
      scope2.isDone()
    })
  })

  describe('revokeToken', () => {
    it('should delegate to the underlying api.revokeToken method', async () => {
      // Covers line 275 of CommercetoolsAuth.ts.
      const auth = new CommercetoolsAuth(defaultConfig)
      const scope = nock('https://auth.us-east-2.aws.commercetools.com')
        .post('/oauth/token/revoke', `token=my-access-token&token_type_hint=access_token`)
        .reply(200, {})

      await expect(
        auth.revokeToken({ tokenValue: 'my-access-token', tokenType: 'access_token' }),
      ).resolves.toBeUndefined()
      expect(scope.isDone()).toBe(true)
    })
  })

  describe('multiple simultaneous requests', () => {
    it('should make all requests wait for the pending client credentials', async () => {
      const scope = nock('https://auth.us-east-2.aws.commercetools.com', {
        encodedQueryParams: true,
      })
        .post('/oauth/token', 'grant_type=client_credentials&scope=defaultClientScope1%3Atest-project-key')
        .reply(delayedReply(1500, 200, defaultResponseToken))
      const auth = new CommercetoolsAuth(defaultConfig)

      const promises: Promise<any>[] = []

      for (let i = 1; i <= 5; i++) {
        setTimeout(() => {
          promises.push(auth.getClientGrant())
        }, i * 10)
      }

      await new Promise<void>((resolve) => {
        setTimeout(async () => {
          const token = await Promise.all(promises)
          expect(token.length).toBe(5)
          scope.isDone()
          resolve()
        }, 1000)
      })
    })
  })
})
