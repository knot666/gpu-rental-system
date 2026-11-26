export declare const AUTH_EMAIL_MAX_LENGTH: 254;
export declare const AUTH_PASSWORD_MIN_LENGTH: 12;
export declare const AUTH_PASSWORD_MAX_LENGTH: 1024;
export declare function normalizeAuthEmail(value: unknown): string | null;
export declare function isValidAuthPassword(value: unknown): value is string;
