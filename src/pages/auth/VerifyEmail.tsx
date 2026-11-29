import { useState, useEffect, useCallback, useRef } from 'react'
import { Navigate, useLocation, useNavigate, useSearchParams } from 'react-router-dom'
import { applyActionCode } from 'firebase/auth'
import { Mail, RefreshCw, CheckCircle2, AlertCircle, LogOut, Send } from 'lucide-react'
import { auth } from '@/lib/firebase'
import { useAuth } from '@/context/AuthContext'
import { BrandLogo } from '@/components/common/BrandLogo'
import { Button } from '@/components/common/Button'

const RESEND_COOLDOWN_SECONDS = 60
const processedActionCodes = new Map<string, Promise<void>>()

function applyVerificationCodeOnce(oobCode: string): Promise<void> {
  const existing = processedActionCodes.get(oobCode)
  if (existing) return existing
  const request = applyActionCode(auth, oobCode)
  processedActionCodes.set(oobCode, request)
  return request
}

interface VerifyLocationState {
  initialEmailSent?: boolean
  initialEmailErrorCode?: string
}

function getCooldownStorageKey(uid: string): string {
  return `scholivo_verify_email_cooldown_${uid}`
}

function getRemainingCooldownSeconds(uid: string): number {
  try {
    const raw = sessionStorage.getItem(getCooldownStorageKey(uid))
    if (!raw) return 0
    const expiresAt = Number(raw)
    if (!Number.isFinite(expiresAt)) return 0
    return Math.max(0, Math.ceil((expiresAt - Date.now()) / 1000))
  } catch {
    return 0
  }
}

function persistCooldown(uid: string, seconds: number) {
  try {
    sessionStorage.setItem(getCooldownStorageKey(uid), String(Date.now() + seconds * 1000))
  } catch {
    // Ignore storage unavailability
  }
}

function getInitialSendErrorMessage(errorCode?: string): string {
  const code = (errorCode || '').toLowerCase()
  if (code === 'auth/too-many-requests') {
    return 'Your account was created, but Firebase temporarily rate-limited sending the verification email. Please wait a moment or click Resend Verification Email to retry.'
  }
  if (code === 'auth/network-request-failed') {
    return 'Your account was created, but a network error prevented sending the verification email. Click Resend Verification Email below to retry now.'
  }
  return 'Your account was created, but we could not send the verification email automatically. Click Resend Verification Email below to send it now.'
}

export default function VerifyEmail() {
  const {
    user,
    role,
    emailVerified,
    loading,
    resendVerificationEmail,
    checkEmailVerification,
    logout,
  } = useAuth()
  const navigate = useNavigate()
  const location = useLocation()
  const [searchParams, setSearchParams] = useSearchParams()

  const modeParam = searchParams.get('mode')
  const oobCodeParam = searchParams.get('oobCode')
  const hasEmailActionCode = Boolean(oobCodeParam && (!modeParam || modeParam === 'verifyEmail'))

  const navState = (location.state as VerifyLocationState | null) ?? null
  const initialEmailSent = navState?.initialEmailSent
  const initialEmailErrorCode = navState?.initialEmailErrorCode

  const [resolvedActionCode, setResolvedActionCode] = useState<string | null>(null)
  const [codeVerifiedSuccess, setCodeVerifiedSuccess] = useState(false)
  const [codeVerificationError, setCodeVerificationError] = useState('')
  const verifyingCode = Boolean(
    hasEmailActionCode && oobCodeParam && resolvedActionCode !== oobCodeParam
  )
  const [checking, setChecking] = useState(false)
  const [resending, setResending] = useState(false)
  const [loggingOut, setLoggingOut] = useState(false)
  const [cooldown, setCooldown] = useState(() => {
    if (!user?.uid) return 0
    const existing = getRemainingCooldownSeconds(user.uid)
    if (existing > 0) return existing
    if (initialEmailSent === true) {
      persistCooldown(user.uid, RESEND_COOLDOWN_SECONDS)
      return RESEND_COOLDOWN_SECONDS
    }
    return 0
  })
  const [emailConfirmedSent, setEmailConfirmedSent] = useState(() => {
    if (initialEmailSent === true) return true
    if (initialEmailSent === false) return false
    if (user?.uid && getRemainingCooldownSeconds(user.uid) > 0) return true
    return false
  })
  const [successMessage, setSuccessMessage] = useState('')
  const [infoMessage, setInfoMessage] = useState('')
  const [errorMessage, setErrorMessage] = useState(() =>
    initialEmailSent === false ? getInitialSendErrorMessage(initialEmailErrorCode) : ''
  )
  const lastAutoCheckRef = useRef(0)
  const initialMountCheckDoneRef = useRef(false)

  // Process incoming Firebase email verification link (?mode=verifyEmail&oobCode=...)
  useEffect(() => {
    if (!hasEmailActionCode || !oobCodeParam) return
    let cancelled = false

    ;(async () => {
      try {
        await applyVerificationCodeOnce(oobCodeParam)
        if (auth.currentUser) {
          await checkEmailVerification().catch(() => {})
        }
        if (!cancelled) {
          setCodeVerificationError('')
          setCodeVerifiedSuccess(true)
          setResolvedActionCode(oobCodeParam)
          setSearchParams({}, { replace: true })
        }
      } catch (err: unknown) {
        const code = ((err as { code?: string })?.code || 'unknown').toLowerCase()
        console.error('[Scholivo VerifyEmail] Applying verification code failed:', { code })
        const alreadyVerified = auth.currentUser
          ? await checkEmailVerification().catch(() => false)
          : false
        if (!cancelled) {
          if (alreadyVerified) {
            setCodeVerificationError('')
            setCodeVerifiedSuccess(true)
          } else if (code === 'auth/expired-action-code') {
            setCodeVerificationError(
              'This verification link has expired. Please request a new verification email.'
            )
          } else if (code === 'auth/invalid-action-code') {
            setCodeVerificationError(
              'This verification link is invalid or has already been used.'
            )
          } else {
            setCodeVerificationError(
              'Could not complete email verification. Please check your connection and try again.'
            )
          }
          setResolvedActionCode(oobCodeParam)
          setSearchParams({}, { replace: true })
        }
      }
    })()

    return () => {
      cancelled = true
    }
  }, [hasEmailActionCode, oobCodeParam, checkEmailVerification, setSearchParams])

  // Refresh verification status when returning directly to /verify-email (e.g. via Firebase Continue URL)
  useEffect(() => {
    if (
      initialMountCheckDoneRef.current ||
      loading ||
      hasEmailActionCode ||
      codeVerifiedSuccess ||
      !user ||
      emailVerified ||
      initialEmailSent !== undefined
    ) {
      return
    }
    initialMountCheckDoneRef.current = true
    checkEmailVerification().catch(() => {})
  }, [loading, hasEmailActionCode, codeVerifiedSuccess, user, emailVerified, initialEmailSent, checkEmailVerification])

  // Countdown timer for resend cooldown
  useEffect(() => {
    if (cooldown <= 0) return
    const timer = window.setInterval(() => {
      setCooldown((prev) => (prev <= 1 ? 0 : prev - 1))
    }, 1000)
    return () => window.clearInterval(timer)
  }, [cooldown])

  const handleCheckVerification = useCallback(
    async (silent = false) => {
      if (!user || checking) return
      if (!silent) {
        setErrorMessage('')
        setInfoMessage('')
        setSuccessMessage('')
      }
      setChecking(true)
      try {
        const verified = await checkEmailVerification()
        if (verified) {
          setSuccessMessage('Email verified! Redirecting to your dashboard…')
          if (role === 'professor') {
            navigate('/dashboard/professor', { replace: true })
          } else if (role === 'student') {
            navigate('/dashboard/student', { replace: true })
          } else {
            navigate('/login', { replace: true })
          }
        } else if (!silent) {
          setInfoMessage(
            'Your email is not verified yet. Please click the verification link in your inbox (and check your spam folder), then try again.'
          )
        }
      } catch (err: unknown) {
        const code = ((err as { code?: string })?.code || 'unknown').toLowerCase()
        console.error('[Scholivo VerifyEmail] Verification status check failed:', {
          uid: user.uid,
          code,
        })
        if (!silent) {
          if (code === 'auth/too-many-requests') {
            setErrorMessage('Too many verification checks. Please wait a moment and try again.')
          } else if (code === 'auth/network-request-failed') {
            setErrorMessage('Network error while checking verification status. Please check your connection and try again.')
          } else {
            setErrorMessage('Unable to check verification status right now. Please try again.')
          }
        }
      } finally {
        setChecking(false)
      }
    },
    [user, checking, checkEmailVerification, role, navigate]
  )

  // Automatically detect verification if the user verified in another tab and returns
  useEffect(() => {
    if (!user || emailVerified) return

    const handleReturnToTab = () => {
      if (document.visibilityState !== 'visible') return
      const now = Date.now()
      if (now - lastAutoCheckRef.current < 5000) return
      lastAutoCheckRef.current = now
      handleCheckVerification(true)
    }

    document.addEventListener('visibilitychange', handleReturnToTab)
    return () => document.removeEventListener('visibilitychange', handleReturnToTab)
  }, [user, emailVerified, handleCheckVerification])

  const handleResend = async () => {
    if (!user || resending || cooldown > 0) return
    setErrorMessage('')
    setInfoMessage('')
    setSuccessMessage('')
    setResending(true)
    try {
      await resendVerificationEmail()
      setEmailConfirmedSent(true)
      persistCooldown(user.uid, RESEND_COOLDOWN_SECONDS)
      setCooldown(RESEND_COOLDOWN_SECONDS)
      setSuccessMessage('A verification email has been sent. Please check your inbox.')
    } catch (err: unknown) {
      const code = ((err as { code?: string })?.code || 'unknown').toLowerCase()
      console.error('[Scholivo VerifyEmail] Resend verification email failed:', {
        uid: user.uid,
        code,
      })
      if (code === 'auth/too-many-requests') {
        setErrorMessage('Too many verification emails requested. Please wait a few minutes before trying again.')
      } else if (code === 'auth/network-request-failed') {
        setErrorMessage('Network error while sending the verification email. Please check your connection and try again.')
      } else {
        setErrorMessage('Could not send verification email right now. Please try again.')
      }
    } finally {
      setResending(false)
    }
  }

  const handleLogout = async () => {
    setLoggingOut(true)
    try {
      await logout()
      navigate('/login', { replace: true })
    } finally {
      setLoggingOut(false)
    }
  }

  if (loading || verifyingCode) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-slate-50">
        <div className="flex flex-col items-center gap-4">
          <div className="w-10 h-10 rounded-2xl bg-blue-600/20 border border-blue-600 animate-pulse" />
          <p className="text-slate-500 text-xs font-medium">
            {verifyingCode ? 'Verifying your email…' : 'Loading session…'}
          </p>
        </div>
      </div>
    )
  }

  if (codeVerifiedSuccess) {
    const continuePath =
      user && role === 'professor'
        ? '/dashboard/professor'
        : user && role === 'student'
        ? '/dashboard/student'
        : '/login'
    const continueLabel =
      user && (role === 'professor' || role === 'student')
        ? 'Continue to Dashboard'
        : 'Continue to Sign In'

    return (
      <div className="min-h-screen bg-slate-50/70 flex items-center justify-center px-4 py-16">
        <div className="w-full max-w-md space-y-6">
          <div className="text-center flex justify-center">
            <BrandLogo iconSize="lg" textSize="lg" showTagline />
          </div>

          <div className="bg-white rounded-3xl border border-slate-200/80 p-8 shadow-2xs space-y-6">
            <div className="flex flex-col items-center text-center space-y-3">
              <div className="w-14 h-14 rounded-2xl bg-emerald-50 border border-emerald-100 flex items-center justify-center text-emerald-600">
                <CheckCircle2 size={26} />
              </div>

              <div className="space-y-1.5">
                <h1 className="font-display text-2xl font-bold text-slate-900 tracking-tight">
                  Email verified!
                </h1>
                <p className="text-slate-500 text-sm">
                  Your email address has been verified successfully. You can now continue to your Scholivo account.
                </p>
              </div>
            </div>

            <Button
              type="button"
              fullWidth
              size="lg"
              onClick={() => navigate(continuePath, { replace: true })}
              className="shadow-xs"
              id="continue-after-verification-btn"
            >
              <span>{continueLabel}</span>
            </Button>
          </div>
        </div>
      </div>
    )
  }

  if (!user && codeVerificationError) {
    return (
      <div className="min-h-screen bg-slate-50/70 flex items-center justify-center px-4 py-16">
        <div className="w-full max-w-md space-y-6">
          <div className="text-center flex justify-center">
            <BrandLogo iconSize="lg" textSize="lg" showTagline />
          </div>

          <div className="bg-white rounded-3xl border border-slate-200/80 p-8 shadow-2xs space-y-6">
            <div className="flex flex-col items-center text-center space-y-3">
              <div className="w-14 h-14 rounded-2xl bg-red-50 border border-red-100 flex items-center justify-center text-red-600">
                <AlertCircle size={26} />
              </div>

              <div className="space-y-1.5">
                <h1 className="font-display text-2xl font-bold text-slate-900 tracking-tight">
                  Verification link issue
                </h1>
                <p className="text-slate-500 text-sm">{codeVerificationError}</p>
              </div>
            </div>

            <Button
              type="button"
              fullWidth
              size="lg"
              onClick={() => navigate('/login', { replace: true })}
              className="shadow-xs"
            >
              <span>Sign In to Request a New Link</span>
            </Button>
          </div>
        </div>
      </div>
    )
  }

  if (!user) {
    return <Navigate to="/login" replace />
  }

  if (emailVerified) {
    if (role === 'professor') {
      return <Navigate to="/dashboard/professor" replace />
    }
    if (role === 'student') {
      return <Navigate to="/dashboard/student" replace />
    }
    return <Navigate to="/login" replace />
  }

  const activeErrorMessage = errorMessage || codeVerificationError

  return (
    <div className="min-h-screen bg-slate-50/70 flex items-center justify-center px-4 py-16">
      <div className="w-full max-w-md space-y-6">
        <div className="text-center flex justify-center">
          <BrandLogo iconSize="lg" textSize="lg" showTagline />
        </div>

        <div className="bg-white rounded-3xl border border-slate-200/80 p-8 shadow-2xs space-y-6">
          <div className="flex flex-col items-center text-center space-y-3">
            <div className="w-14 h-14 rounded-2xl bg-blue-50 border border-blue-100 flex items-center justify-center text-blue-600">
              <Mail size={26} />
            </div>

            <div className="space-y-1.5">
              <h1 className="font-display text-2xl font-bold text-slate-900 tracking-tight">
                Verify your email address
              </h1>
              <p className="text-slate-500 text-sm">
                {emailConfirmedSent
                  ? "We've sent a verification link to:"
                  : initialEmailSent === false
                  ? 'Verification email not sent yet for:'
                  : 'Please verify ownership of your registered email:'}
              </p>
            </div>

            <div className="w-full rounded-xl bg-slate-50 border border-slate-200/80 px-4 py-2.5 text-sm font-semibold text-slate-900 break-all">
              {user.email || 'your registered email address'}
            </div>

            <p className="text-xs text-slate-500 leading-relaxed pt-1">
              {emailConfirmedSent
                ? "Open your inbox and click the verification link from Firebase to activate your Scholivo account. If you don't see it within a minute, check your spam or junk folder."
                : initialEmailSent === false
                ? 'Click "Resend Verification Email" below to send a verification link to your inbox, then open the link to activate your Scholivo account.'
                : 'Check your inbox (and spam or junk folder) for a Firebase verification link, or click "Resend Verification Email" below to request a new link.'}
            </p>
          </div>

          {successMessage && (
            <div
              role="status"
              className="rounded-xl bg-emerald-50 border border-emerald-200 px-4 py-3 text-xs font-semibold text-emerald-700 flex items-start gap-2.5"
            >
              <CheckCircle2 size={16} className="shrink-0 mt-0.5 text-emerald-600" />
              <span>{successMessage}</span>
            </div>
          )}

          {infoMessage && (
            <div
              role="status"
              className="rounded-xl bg-amber-50 border border-amber-200 px-4 py-3 text-xs font-semibold text-amber-800 flex items-start gap-2.5"
            >
              <AlertCircle size={16} className="shrink-0 mt-0.5 text-amber-600" />
              <span>{infoMessage}</span>
            </div>
          )}

          {activeErrorMessage && (
            <div
              role="alert"
              className="rounded-xl bg-red-50 border border-red-200 px-4 py-3 text-xs font-semibold text-red-600 flex items-start gap-2.5"
            >
              <AlertCircle size={16} className="shrink-0 mt-0.5 text-red-500" />
              <span>{activeErrorMessage}</span>
            </div>
          )}

          <div className="space-y-3">
            <Button
              type="button"
              fullWidth
              size="lg"
              loading={checking}
              onClick={() => handleCheckVerification(false)}
              className="shadow-xs"
              id="check-email-verified-btn"
            >
              {!checking && <RefreshCw size={15} />}
              <span>{checking ? 'Checking verification status…' : "I've Verified My Email"}</span>
            </Button>

            <Button
              type="button"
              variant="outline"
              fullWidth
              size="md"
              loading={resending}
              disabled={cooldown > 0 || resending}
              onClick={handleResend}
              id="resend-verification-email-btn"
            >
              {!resending && <Send size={14} />}
              <span>
                {cooldown > 0
                  ? `Resend Verification Email (${cooldown}s)`
                  : 'Resend Verification Email'}
              </span>
            </Button>
          </div>

          <div className="pt-4 border-t border-slate-100 flex items-center justify-between gap-3">
            <span className="text-xs text-slate-500">
              Signed in with the wrong email?
            </span>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              loading={loggingOut}
              onClick={handleLogout}
              className="text-xs text-slate-600 hover:text-red-600"
              id="verify-email-logout-btn"
            >
              <LogOut size={14} />
              <span>Logout</span>
            </Button>
          </div>
        </div>
      </div>
    </div>
  )
}
