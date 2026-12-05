export interface AuthUser {
  id: string;
  email: string;
  name?: string;
}

export interface LoginRequest {
  email: string;
  password: string;
}

export interface RegisterRequest {
  email: string;
  password: string;
  name?: string;
}

export interface AuthResponse {
  token: string;
  user: AuthUser;
}

/**
 * Placeholder authentication service structure for the future Spring Security + JWT migration.
 * Authentication is intentionally not implemented yet.
 */
export const authService = {
  async login(_credentials: LoginRequest): Promise<AuthResponse> {
    throw new Error('Authentication is not implemented yet.');
  },

  async register(_payload: RegisterRequest): Promise<AuthResponse> {
    throw new Error('Authentication is not implemented yet.');
  },

  logout(): void {
    // JWT session cleanup will be implemented with Spring Security integration.
  },

  getToken(): string | null {
    return null;
  },
};
