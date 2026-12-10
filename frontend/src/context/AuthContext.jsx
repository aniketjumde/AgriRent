import React, { createContext, useState, useEffect, useContext } from 'react';

const AuthContext = createContext();

// Use the same-origin /api path by default so Vite's proxy can reach Django
// without browser code depending on localhost. Set VITE_API_BASE_URL only when
// the API is intentionally hosted at a separate browser-reachable origin.
const BACKEND_BASE = (import.meta.env.VITE_API_BASE_URL || "").replace(/\/$/, "");

const getSafeStorageItem = (key, fallback = null) => {
  try {
    return localStorage.getItem(key) || fallback;
  } catch (e) {
    console.warn("Storage access restricted:", e);
    return fallback;
  }
};

const setSafeStorageItem = (key, value) => {
  try {
    localStorage.setItem(key, value);
  } catch (e) {
    console.warn("Storage writing restricted:", e);
  }
};

const removeSafeStorageItem = (key) => {
  try {
    localStorage.removeItem(key);
  } catch (e) {
    console.warn("Storage deletion restricted:", e);
  }
};

export const AuthProvider = ({ children }) => {
  const [user, setUser] = useState(null);
  const [token, setToken] = useState(() => getSafeStorageItem('accessToken'));
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);

  // Refresh token rotation handler to prevent infinite loops and handle expiration
  const refreshAuthToken = async () => {
    const refreshToken = getSafeStorageItem('refreshToken');
    if (!refreshToken || refreshToken.startsWith('mock-')) return null;

    try {
      const response = await fetch(`${BACKEND_BASE}/api/auth/refresh/`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ refresh: refreshToken })
      });

      if (!response.ok) {
        logout();
        return null;
      }

      const data = await response.json();
      if (data.access) {
        setSafeStorageItem('accessToken', data.access);
        setToken(data.access);
        if (data.refresh) {
          setSafeStorageItem('refreshToken', data.refresh);
        }
        return data.access;
      }
    } catch (e) {
      console.warn("Token refresh attempt failed:", e.message);
      logout();
      return null;
    }
    return null;
  };

  const apiFetch = async (endpoint, options = {}) => {
    // Retired browser mock sessions cannot authenticate against the real API.
    const localToken = getSafeStorageItem('accessToken');
    if (localToken?.startsWith('mock-')) {
      throw new Error('Browser demo sessions have been retired. Sign out and use the isolated Pune demo server.');
    }

    const headers = {
      'Content-Type': 'application/json',
      ...options.headers,
    };

    let activeToken = token || getSafeStorageItem('accessToken');
    if (activeToken) {
      headers['Authorization'] = `Bearer ${activeToken}`;
    }

    try {
      let response = await fetch(`${BACKEND_BASE}${endpoint}`, {
        ...options,
        headers,
      });

      // Handle 401 token expiration by attempting refresh once
      if (response.status === 401 && activeToken && !endpoint.includes('/api/auth/')) {
        const newAccess = await refreshAuthToken();
        if (newAccess) {
          headers['Authorization'] = `Bearer ${newAccess}`;
          response = await fetch(`${BACKEND_BASE}${endpoint}`, {
            ...options,
            headers,
          });
        }
      }

      if (!response.ok) {
        let errData;
        try {
          errData = await response.json();
        } catch {
          errData = { error: `Server returned HTTP ${response.status}: ${response.statusText || 'Error'}` };
        }
        const errorMsg = errData.error || errData.detail || (typeof errData === 'object' ? Object.values(errData).flat().join(' ') : JSON.stringify(errData));
        const error = new Error(errorMsg);
        error.status = response.status;
        error.data = errData;
        throw error;
      }

      if (response.status === 204) return null;
      return await response.json();
    } catch (e) {
      const isNetworkFailure = e.name === 'TypeError' || e.message?.toLowerCase().includes('failed to fetch');
      if (isNetworkFailure) {
        throw new Error('AgriRent service is unreachable. No demo data or payment has been substituted.', { cause: e });
      }

      throw e;
    }
  };

  useEffect(() => {
    const bootstrapAuth = async () => {
      const activeToken = getSafeStorageItem('accessToken');
      if (activeToken) {
        try {
          const profile = await apiFetch('/api/auth/me/');
          setUser(profile);
        } catch (e) {
          console.error("Failed to restore profile session:", e.message);
          logout();
        }
      }
      setLoading(false);
    };
    bootstrapAuth();
  }, []);

  const login = async (emailOrUsername, password) => {
    setError(null);
    try {
      const data = await apiFetch('/api/auth/login/', {
        method: 'POST',
        body: JSON.stringify({
          identifier: emailOrUsername,
          email: emailOrUsername,
          username: emailOrUsername,
          password
        })
      });
      setSafeStorageItem('accessToken', data.token.access);
      setSafeStorageItem('refreshToken', data.token.refresh);
      setToken(data.token.access);
      setUser(data.user);
      return data;
    } catch (e) {
      setError(e.message);
      throw e;
    }
  };

  const register = async (username, email, password, role, phone_number) => {
    setError(null);
    try {
      const data = await apiFetch('/api/auth/register/', {
        method: 'POST',
        body: JSON.stringify({ username, email, password, role, phone_number })
      });
      if (data.token) {
        setSafeStorageItem('accessToken', data.token.access);
        setSafeStorageItem('refreshToken', data.token.refresh);
        setToken(data.token.access);
        setUser(data.user);
      }
      return data;
    } catch (e) {
      setError(e.message);
      throw e;
    }
  };

  const verifyEmail = async (email, tokenOrCode) => {
    setError(null);
    try {
      const data = await apiFetch('/api/auth/verify-email/', {
        method: 'POST',
        body: JSON.stringify({
          email,
          token: tokenOrCode,
          otp_code: tokenOrCode
        })
      });
      if (data.token) {
        setSafeStorageItem('accessToken', data.token.access);
        setSafeStorageItem('refreshToken', data.token.refresh);
        setToken(data.token.access);
        setUser(data.user);
      }
      return data;
    } catch (e) {
      setError(e.message);
      throw e;
    }
  };

  const resendVerificationCode = async (emailOrUsername) => {
    setError(null);
    try {
      const data = await apiFetch('/api/auth/resend-code/', {
        method: 'POST',
        body: JSON.stringify({
          email: emailOrUsername,
          username: emailOrUsername
        })
      });
      return data;
    } catch (e) {
      setError(e.message);
      throw e;
    }
  };

  const verifyOtp = verifyEmail;

  const logout = async () => {
    const refreshToken = getSafeStorageItem('refreshToken');
    if (refreshToken && !refreshToken.startsWith('mock-') && !refreshToken.startsWith('sb-')) {
      try {
        await apiFetch('/api/auth/logout/', {
          method: 'POST',
          body: JSON.stringify({ refresh: refreshToken })
        });
      } catch (e) {
        console.warn("Logout server revocation skipped:", e.message);
      }
    }
    removeSafeStorageItem('accessToken');
    removeSafeStorageItem('refreshToken');
    removeSafeStorageItem('agrirent_use_mock_mode');
    setToken(null);
    setUser(null);
    setError(null);
  };

  const forgotPassword = async (emailOrUsername) => {
    try {
      return await apiFetch('/api/auth/forgot-password/', {
        method: 'POST',
        body: JSON.stringify({
          email: emailOrUsername,
          username: emailOrUsername
        })
      });
    } catch (e) {
      throw e;
    }
  };

  const resetPassword = async (emailOrUsername, tokenOrCode, new_password) => {
    try {
      return await apiFetch('/api/auth/reset-password/', {
        method: 'POST',
        body: JSON.stringify({
          email: emailOrUsername,
          username: emailOrUsername,
          token: tokenOrCode,
          otp_code: tokenOrCode,
          new_password
        })
      });
    } catch (e) {
      throw e;
    }
  };

  return (
    <AuthContext.Provider value={{
      user,
      token,
      loading,
      error,
      login,
      register,
      verifyEmail,
      verifyOtp,
      resendVerificationCode,
      logout,
      forgotPassword,
      resetPassword,
      apiFetch,
      backendUrl: BACKEND_BASE
    }}>
      {children}
    </AuthContext.Provider>
  );
};

export const useAuth = () => useContext(AuthContext);
