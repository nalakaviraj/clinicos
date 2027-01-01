import { useState, type FormEvent } from 'react'

type Account = { id: string; branchId: string; email: string; fullName: string; role: 'receptionist' | 'doctor' | 'admin' }

export default function MyAccountWorkspace({ api, token, user, onUserUpdate }: { api: string; token: string; user: Account; onUserUpdate: (user: Account) => void }) {
  const [saving, setSaving] = useState(false)
  const [notice, setNotice] = useState('')

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); setSaving(true); setNotice('')
    const formElement = event.currentTarget
    const form = new FormData(formElement)
    try {
      const response = await fetch(`${api}/api/auth/me`, {
        method: 'PATCH', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ fullName: form.get('fullName'), currentPassword: form.get('currentPassword'), newPassword: form.get('newPassword') || undefined }),
      })
      const result = await response.json()
      if (!response.ok) throw new Error(result.error ?? 'Account settings could not be saved.')
      onUserUpdate(result.user)
      formElement.reset()
      setNotice('Account settings saved. Other signed-in devices must sign in again if you changed your password.')
    } catch (error) { setNotice(error instanceof Error ? error.message : 'Account settings could not be saved.') }
    finally { setSaving(false) }
  }

  return <div className="my-account-workspace">
    <div className="settings-intro"><div><h2>My account</h2><p>Update the name shown in ClinicOS and change your sign-in password.</p></div><span>{user.role}</span></div>
    {notice && <div className="settings-notice" role="status">{notice}<button type="button" onClick={() => setNotice('')} aria-label="Dismiss">×</button></div>}
    <form className="add-staff-form" onSubmit={save}><div className="settings-form-grid"><label>Full name<input name="fullName" defaultValue={user.fullName} autoComplete="name" required maxLength={160} /></label><label>Email<input value={user.email} readOnly aria-readonly="true" /></label><label>Current password<input name="currentPassword" type="password" autoComplete="current-password" required maxLength={200} /></label><label>New password <small>Leave blank to keep it</small><input name="newPassword" type="password" autoComplete="new-password" minLength={12} maxLength={200} /></label></div><p className="medicine-sync-footnote">Use at least 12 characters. Saving a new password signs out your other active sessions.</p><div className="settings-actions"><button type="submit" className="primary" disabled={saving}>{saving ? 'Saving…' : 'Save account settings'}</button></div></form>
  </div>
}
