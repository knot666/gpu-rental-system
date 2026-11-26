export type Role = 'student' | 'admin';
export interface Identity { id: string; email: string; role: Role; emergencyAccess: boolean }
export interface ApiError { code: string; message: string; details: unknown; requestId: string }
export interface AuthResult { user: Identity; csrfToken: string }
