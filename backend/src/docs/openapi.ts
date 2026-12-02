/**
 * OpenAPI 3 (Swagger) description of every endpoint.
 * Served as an interactive page at /docs — you can click "Authorize", paste a
 * token, and call any endpoint from the browser.
 */

type Schema = Record<string, unknown>;

const ref = (name: string) => ({ $ref: `#/components/schemas/${name}` });
const json = (schema: Schema) => ({ content: { 'application/json': { schema } } });
const body = (schema: Schema, required = true) => ({ required, ...json(schema) });
const obj = (properties: Record<string, Schema>, required: string[] = []) => ({ type: 'object', properties, required });
const str = (extra: Schema = {}) => ({ type: 'string', ...extra });
const uuid = { type: 'string', format: 'uuid' };
const num = (extra: Schema = {}) => ({ type: 'number', ...extra });
const bool = { type: 'boolean' };
const pathId = { name: 'id', in: 'path', required: true, schema: uuid };
const q = (name: string, schema: Schema, description?: string, required = false) => ({ name, in: 'query', required, schema, description });
const pageParams = [q('page', { type: 'integer', minimum: 1, default: 1 }), q('limit', { type: 'integer', minimum: 1, maximum: 100, default: 20 })];

const ok = (description = 'Success', schema: Schema = obj({ data: { type: 'object' } })) => ({ description, ...json(schema) });
const err = { description: 'Error', ...json(ref('Error')) };
const std = { 400: err, 401: err, 403: err, 404: err };

const secured = { security: [{ bearerAuth: [] }] };

function op(tag: string, summary: string, extra: Schema = {}, responses: Schema = { 200: ok() }) {
  return { tags: [tag], summary, ...secured, responses: { ...responses, ...std }, ...extra };
}
function publicOp(tag: string, summary: string, extra: Schema = {}, responses: Schema = { 200: ok() }) {
  return { tags: [tag], summary, security: [], responses: { ...responses, 400: err, 401: err, 429: err }, ...extra };
}

/** Works for guests (no token) AND signed-in users. */
function guestOp(tag: string, summary: string, extra: Schema = {}, responses: Schema = { 200: ok() }) {
  return { ...op(tag, `${summary}  (guests allowed)`, extra, responses), security: [{}, { bearerAuth: [] }] };
}

const reasonBody = body(obj({ reason: str({ minLength: 5 }) }, ['reason']));

export const openApiSpec = {
  openapi: '3.0.3',
  info: {
    title: 'Moto Discovery API',
    version: '1.0.0',
    description:
      'Backend for Moto Discovery — connects passengers with nearby motorcycle-taxi drivers in Rwanda.\n\n' +
      '**Auth:** call `/auth/login` or `/auth/otp/verify`, copy `data.tokens.accessToken`, click **Authorize** and paste it.\n\n' +
      '**Errors** always look like `{ "error": { "code": "...", "message": "..." } }`.\n\n' +
      '**Guests:** discovery endpoints and public driver profiles work without a token.\n\n' +
      '**Real-time:** connect with Socket.IO to the same host, `auth: { token }`. Events: `message:send`, `conversation:read`, `typing`, `driver:location`, `passenger:location` (client→server) and `message:new`, `message:delivered`, `message:read`, `typing`, `notification:new`, `account:suspended`, `passenger:location`, `passenger:location:stopped` (server→client).',
  },
  servers: [{ url: '/api/v1' }],
  tags: [
    { name: 'Auth' },
    { name: 'Users' },
    { name: 'Drivers (self)' },
    { name: 'Discovery' },
    { name: 'Passengers' },
    { name: 'Reports' },
    { name: 'Messaging' },
    { name: 'Notifications' },
    { name: 'Admin' },
  ],
  components: {
    securitySchemes: { bearerAuth: { type: 'http', scheme: 'bearer', bearerFormat: 'JWT' } },
    schemas: {
      Error: obj({
        error: obj({ code: str({ example: 'VALIDATION_ERROR' }), message: str(), details: { type: 'array', items: { type: 'object' } } }),
      }),
      User: obj({
        id: uuid,
        fullName: str(),
        phone: str({ example: '+250788123456', nullable: true }),
        email: str({ nullable: true }),
        phoneVerified: bool,
        emailVerified: bool,
        roles: { type: 'array', items: str({ enum: ['PASSENGER', 'DRIVER', 'ADMIN', 'SUPER_ADMIN'] }) },
        accountStatus: str({ enum: ['ACTIVE', 'SUSPENDED'] }),
      }),
      Tokens: obj({ accessToken: str(), refreshToken: str(), tokenType: str({ example: 'Bearer' }), expiresIn: str({ example: '15m' }) }),
      AuthResult: obj({ data: obj({ user: ref('User'), tokens: ref('Tokens') }) }),
      Motorcycle: obj(
        { plateNumber: str({ example: 'RC 123 A' }), make: str({ example: 'TVS' }), model: str({ example: 'HLX 125' }), color: str({ example: 'Red' }), year: { type: 'integer', example: 2022 } },
        ['plateNumber', 'make', 'model', 'color'],
      ),
      NearbyDriver: obj({
        id: uuid,
        fullName: str(),
        area: str(),
        verificationStatus: str({ enum: ['UNVERIFIED', 'PENDING', 'APPROVED', 'REJECTED'] }),
        trustLevel: str({ enum: ['VERIFIED', 'PENDING_VERIFICATION', 'UNVERIFIED'] }),
        trustLabel: str({ example: 'Unverified driver — low trust' }),
        distanceKm: num({ example: 0.85 }),
        etaMinutes: { type: 'integer', example: 2 },
        location: obj({ latitude: num(), longitude: num(), updatedAt: str({ format: 'date-time' }) }),
        motorcycle: ref('Motorcycle'),
      }),
      Message: obj({ id: uuid, conversationId: uuid, senderId: uuid, body: str(), deliveredAt: str({ nullable: true }), readAt: str({ nullable: true }), createdAt: str() }),
      PageMeta: obj({ page: { type: 'integer' }, limit: { type: 'integer' }, total: { type: 'integer' }, totalPages: { type: 'integer' } }),
    },
  },
  paths: {
    // ---------------------------------------------------------------- Auth
    '/auth/register': {
      post: publicOp(
        'Auth',
        'Create an account (sends an OTP to verify the phone/e-mail)',
        {
          requestBody: body(
            obj(
              {
                fullName: str({ example: 'Jean Bosco' }),
                phone: str({ example: '0788123456' }),
                email: str({ example: 'jean@example.com' }),
                password: str({ example: 'Secret123' }),
                accountType: str({ enum: ['PASSENGER', 'DRIVER', 'BOTH'], default: 'PASSENGER' }),
              },
              ['fullName'],
            ),
          ),
        },
        { 201: ok('Created'), 409: err },
      ),
    },
    '/auth/otp/request': {
      post: publicOp('Auth', 'Send a 6-digit code (login or verification)', {
        requestBody: body(obj({ identifier: str({ example: '0788123456' }), purpose: str({ enum: ['VERIFY_CONTACT', 'LOGIN'] }) }, ['identifier', 'purpose'])),
      }),
    },
    '/auth/otp/verify': {
      post: publicOp(
        'Auth',
        'Verify the code → returns user + tokens',
        { requestBody: body(obj({ identifier: str(), purpose: str({ enum: ['VERIFY_CONTACT', 'LOGIN'] }), code: str({ example: '123456' }) }, ['identifier', 'purpose', 'code'])) },
        { 200: ok('Signed in', ref('AuthResult')) },
      ),
    },
    '/auth/login': {
      post: publicOp(
        'Auth',
        'Log in with phone/e-mail + password',
        { requestBody: body(obj({ identifier: str({ example: 'superadmin@motodiscovery.rw' }), password: str({ example: 'SuperAdmin#2026' }) }, ['identifier', 'password'])) },
        { 200: ok('Signed in', ref('AuthResult')) },
      ),
    },
    '/auth/google': {
      post: publicOp('Auth', 'Sign in with a Google ID token (Gmail)', { requestBody: body(obj({ idToken: str() }, ['idToken'])) }, { 200: ok('Signed in', ref('AuthResult')) }),
    },
    '/auth/refresh': {
      post: publicOp('Auth', 'Exchange a refresh token for a new token pair (rotation)', { requestBody: body(obj({ refreshToken: str() }, ['refreshToken'])) }),
    },
    '/auth/logout': {
      post: publicOp('Auth', 'Revoke a refresh token', { requestBody: body(obj({ refreshToken: str() }, ['refreshToken'])) }, { 204: { description: 'Logged out' } }),
    },
    '/auth/password/forgot': {
      post: publicOp('Auth', 'Forgot password, step 1: send a reset code to the phone/e-mail', {
        requestBody: body(obj({ identifier: str({ example: '0700000001' }) }, ['identifier'])),
      }),
    },
    '/auth/password/reset': {
      post: publicOp(
        'Auth',
        'Forgot password, step 2: code + new password → signs out all old sessions, returns user + tokens',
        {
          requestBody: body(
            obj({ identifier: str({ example: '0700000001' }), code: str({ example: '123456' }), newPassword: str({ example: 'NewSecret123' }) }, ['identifier', 'code', 'newPassword']),
          ),
        },
        { 200: ok('Password changed, signed in', ref('AuthResult')) },
      ),
    },
    '/auth/password/change': {
      post: op(
        'Auth',
        'Change my password (current password required if I have one). Other sessions are signed out.',
        { requestBody: body(obj({ currentPassword: str(), newPassword: str({ example: 'NewSecret123' }) }, ['newPassword'])) },
        { 200: ok('Password changed', ref('AuthResult')) },
      ),
    },
    '/auth/me': { get: op('Auth', 'Current user with passenger/driver profiles') },

    // --------------------------------------------------------------- Users
    '/users/me': {
      patch: op('Users', 'Update my name / phone / e-mail (new contacts must be re-verified)', {
        requestBody: body(obj({ fullName: str(), phone: str(), email: str() })),
      }),
    },
    '/users/me/roles': {
      post: op('Users', 'Add PASSENGER or DRIVER role to my account', { requestBody: body(obj({ role: str({ enum: ['PASSENGER', 'DRIVER'] }) }, ['role'])) }, { 201: ok() }),
    },

    // -------------------------------------------------------- Drivers (self)
    '/drivers/me': {
      post: op('Drivers (self)', 'Register as a driver with motorcycle', {
        requestBody: body(obj({ bio: str(), area: str({ example: 'Kimironko' }), motorcycle: ref('Motorcycle') }, ['motorcycle'])),
      }, { 201: ok() }),
      get: op('Drivers (self)', 'My driver profile (incl. whether passengers can see me)'),
      patch: op('Drivers (self)', 'Update bio / area', { requestBody: body(obj({ bio: str(), area: str() })) }),
    },
    '/drivers/me/motorcycle': { put: op('Drivers (self)', 'Create/replace my motorcycle', { requestBody: body(ref('Motorcycle')) }) },
    '/drivers/me/availability': {
      patch: op('Drivers (self)', 'Go online / offline', { requestBody: body(obj({ isOnline: bool }, ['isOnline'])) }),
    },
    '/drivers/me/location': {
      put: op('Drivers (self)', 'Send my GPS position (refused if sharing is off)', {
        requestBody: body(obj({ latitude: num({ example: -1.9441 }), longitude: num({ example: 30.0619 }) }, ['latitude', 'longitude'])),
      }),
    },
    '/drivers/me/location-sharing': {
      patch: op('Drivers (self)', 'Turn location sharing on/off (off = position erased + offline)', { requestBody: body(obj({ enabled: bool }, ['enabled'])) }),
    },
    '/drivers/me/contacts': { get: op('Drivers (self)', 'Passengers who contacted me recently') },
    '/drivers/me/passengers': {
      get: op('Drivers (self)', 'Passengers who called/messaged me in the last 2 h, with their live pickup point (null if not shared or stale)'),
    },
    '/drivers/me/kyc': {
      post: op(
        'Drivers (self)',
        'Submit KYC documents (multipart). Required: NATIONAL_ID, DRIVING_LICENSE, SELFIE',
        {
          requestBody: {
            required: true,
            content: {
              'multipart/form-data': {
                schema: obj({
                  NATIONAL_ID: str({ format: 'binary' }),
                  DRIVING_LICENSE: str({ format: 'binary' }),
                  SELFIE: str({ format: 'binary' }),
                  MOTORCYCLE_REGISTRATION: str({ format: 'binary' }),
                  INSURANCE: str({ format: 'binary' }),
                }),
              },
            },
          },
        },
        { 201: ok(), 409: err },
      ),
      get: op('Drivers (self)', 'My KYC submissions and their status'),
    },
    '/drivers/me/kyc/documents/{id}': {
      get: op('Drivers (self)', 'Download one of my documents', { parameters: [pathId] }, { 200: { description: 'File' } }),
    },
    '/drivers/{id}': {
      get: guestOp('Discovery', 'Public driver profile (pass lat/lng to get distance)', {
        parameters: [pathId, q('lat', num()), q('lng', num())],
      }),
    },

    // ----------------------------------------------------------- Discovery
    '/discovery/drivers/nearby': {
      get: guestOp(
        'Discovery',
        'Available drivers near a point, nearest first',
        {
          parameters: [
            q('lat', num({ example: -1.9441 }), 'Passenger latitude', true),
            q('lng', num({ example: 30.0619 }), 'Passenger longitude', true),
            q('radiusKm', num({ example: 3 }), 'Default 3, max 20'),
            q('verifiedOnly', str({ enum: ['true', 'false'] })),
            q('search', str(), 'Name, area or plate'),
            q('limit', { type: 'integer', maximum: 100 }),
          ],
        },
        { 200: ok('Drivers', obj({ data: { type: 'array', items: ref('NearbyDriver') }, meta: obj({ radiusKm: num(), count: { type: 'integer' } }) })) },
      ),
    },
    '/discovery/drivers': {
      get: guestOp('Discovery', '"All" tab — browse every active driver (paginated)', { parameters: [...pageParams, q('search', str())] }),
    },

    // ---------------------------------------------------------- Passengers
    '/passengers/me': {
      get: op('Passengers', 'My passenger profile'),
      patch: op('Passengers', 'Update home area / preferred radius', { requestBody: body(obj({ homeArea: str(), preferredRadiusKm: num() })) }),
    },
    '/passengers/me/contacts': {
      post: op('Passengers', 'Record a call/message to a driver → returns the driver phone', {
        requestBody: body(obj({ driverId: uuid, type: str({ enum: ['CALL', 'MESSAGE'] }) }, ['driverId'])),
      }, { 201: ok() }),
    },
    '/passengers/me/recent': { get: op('Passengers', '"Recent" tab: last contact per driver') },
    '/passengers/me/location': {
      put: op('Passengers', 'Send my live pickup point → pushed only to drivers I called/messaged in the last 2 h', {
        requestBody: body(obj({ latitude: num({ example: -1.9536 }), longitude: num({ example: 30.0927 }) }, ['latitude', 'longitude'])),
      }),
    },
    '/passengers/me/location-sharing': {
      patch: op('Passengers', 'Turn live location sharing on/off (off = position erased)', { requestBody: body(obj({ enabled: bool }, ['enabled'])) }),
    },

    // ------------------------------------------------------------- Reports
    '/reports': {
      post: op('Reports', 'Report a driver', {
        requestBody: body(
          obj(
            {
              driverId: uuid,
              reason: str({ enum: ['UNSAFE_DRIVING', 'HARASSMENT', 'OVERCHARGING', 'NO_SHOW', 'FAKE_PROFILE', 'OTHER'] }),
              description: str({ minLength: 10 }),
            },
            ['driverId', 'reason', 'description'],
          ),
        ),
      }, { 201: ok(), 409: err }),
    },
    '/reports/mine': { get: op('Reports', 'Reports I filed', { parameters: pageParams }) },

    // ----------------------------------------------------------- Messaging
    '/conversations': {
      post: op('Messaging', 'Start (or reopen) a chat with a driver', { requestBody: body(obj({ driverId: uuid }, ['driverId'])) }, { 201: ok() }),
      get: op('Messaging', 'My conversations with last message + unread count'),
    },
    '/conversations/{id}/messages': {
      get: op('Messaging', 'Message history (newest first). Pass `before` for older', {
        parameters: [pathId, q('limit', { type: 'integer', default: 30 }), q('before', uuid, 'Message id cursor')],
      }),
      post: op('Messaging', 'Send a message', { parameters: [pathId], requestBody: body(obj({ body: str() }, ['body'])) }, { 201: ok('Sent', obj({ data: ref('Message') })) }),
    },
    '/conversations/{id}/read': { post: op('Messaging', 'Mark all messages from the other person as read', { parameters: [pathId] }) },

    // ------------------------------------------------------- Notifications
    '/notifications': { get: op('Notifications', 'My notifications', { parameters: [...pageParams, q('unreadOnly', str({ enum: ['true', 'false'] }))] }) },
    '/notifications/{id}/read': { patch: op('Notifications', 'Mark one as read', { parameters: [pathId] }, { 204: { description: 'Done' } }) },
    '/notifications/read-all': { post: op('Notifications', 'Mark all as read') },

    // --------------------------------------------------------------- Admin
    '/admin/dashboard': { get: op('Admin', 'Dashboard statistics  [dashboard:read]') },
    '/admin/drivers': {
      get: op('Admin', 'List drivers with filters  [users:read]', {
        parameters: [
          ...pageParams,
          q('verificationStatus', str({ enum: ['UNVERIFIED', 'PENDING', 'APPROVED', 'REJECTED'] })),
          q('accountStatus', str({ enum: ['ACTIVE', 'SUSPENDED'] })),
          q('online', str({ enum: ['true', 'false'] })),
          q('search', str()),
        ],
      }),
    },
    '/admin/drivers/{id}': { get: op('Admin', 'Driver detail incl. KYC submissions  [users:read]', { parameters: [pathId] }) },
    '/admin/drivers/{id}/approve': {
      post: op('Admin', 'Approve KYC  [drivers:verify]', { parameters: [pathId], requestBody: body(obj({ note: str() }), false) }, { 200: ok(), 409: err }),
    },
    '/admin/drivers/{id}/reject': { post: op('Admin', 'Reject KYC (reason required)  [drivers:verify]', { parameters: [pathId], requestBody: reasonBody }, { 200: ok(), 409: err }) },
    '/admin/kyc/documents/{id}': { get: op('Admin', 'View a KYC document (audited)  [kyc:read]', { parameters: [pathId] }, { 200: { description: 'File' } }) },
    '/admin/users/{id}/suspend': { post: op('Admin', 'Suspend any user (reason required)  [users:suspend]', { parameters: [pathId], requestBody: reasonBody }, { 200: ok(), 409: err }) },
    '/admin/users/{id}/reactivate': {
      post: op('Admin', 'Reactivate a user  [users:suspend]', { parameters: [pathId], requestBody: body(obj({ reason: str() }), false) }, { 200: ok(), 409: err }),
    },
    '/admin/passengers': {
      get: op('Admin', 'List passengers  [users:read]', { parameters: [...pageParams, q('accountStatus', str({ enum: ['ACTIVE', 'SUSPENDED'] })), q('search', str())] }),
    },
    '/admin/passengers/{id}': { get: op('Admin', 'Passenger detail  [users:read]', { parameters: [pathId] }) },
    '/admin/reports': {
      get: op('Admin', 'List reports  [reports:read]', {
        parameters: [...pageParams, q('status', str({ enum: ['OPEN', 'UNDER_REVIEW', 'RESOLVED', 'DISMISSED'] })), q('driverId', uuid)],
      }),
    },
    '/admin/reports/{id}': { get: op('Admin', 'Report detail with notes  [reports:read]', { parameters: [pathId] }) },
    '/admin/reports/{id}/status': {
      patch: op(
        'Admin',
        'Move report: OPEN→UNDER_REVIEW|DISMISSED, UNDER_REVIEW→RESOLVED|DISMISSED  [reports:manage]',
        { parameters: [pathId], requestBody: body(obj({ status: str({ enum: ['UNDER_REVIEW', 'RESOLVED', 'DISMISSED'] }), note: str() }, ['status'])) },
        { 200: ok(), 409: err },
      ),
    },
    '/admin/reports/{id}/notes': { post: op('Admin', 'Add an internal note  [reports:manage]', { parameters: [pathId], requestBody: body(obj({ body: str() }, ['body'])) }, { 201: ok() }) },
    '/admin/audit-logs': {
      get: op('Admin', 'Audit trail of admin actions  [audit:read]', {
        parameters: [...pageParams, q('actorId', uuid), q('targetType', str()), q('targetId', str()), q('action', str())],
      }),
    },
    '/admin/admins': {
      get: op('Admin', 'List admins  [admins:manage — super admin]'),
      post: op('Admin', 'Create an admin  [admins:manage — super admin]', {
        requestBody: body(obj({ fullName: str(), email: str(), password: str({ minLength: 10 }), role: str({ enum: ['ADMIN', 'SUPER_ADMIN'] }) }, ['fullName', 'email', 'password'])),
      }, { 201: ok() }),
    },
  },
};
