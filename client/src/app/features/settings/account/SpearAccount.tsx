// Spear: Account settings additions: pronouns, password change and (admins) invite codes.
import React, { FormEventHandler, useEffect, useState } from 'react';
import type { AdminRoom as Room } from '../../../plugins/spear/invites';
import { Box, Button, Checkbox, color, config, Input, Spinner, Text } from 'folds';
import { SequenceCard } from '../../../components/sequence-card';
import { SequenceCardStyle } from '../styles.css';
import { SettingTile } from '../../../components/setting-tile';
import { PasswordInput } from '../../../components/password-input';
import { useClient } from '../../../hooks/useClient';
import {
  changePassword,
  fetchPronouns,
  PRONOUNS_MAX,
  setMyPronouns,
} from '../../../plugins/spear/profile';
import {
  findAdminRoom,
  INVITE_MAX_AGE,
  InviteCode,
  inviteLink,
  issueInviteCode,
} from '../../../plugins/spear/invites';
import { copyToClipboard } from '../../../utils/dom';

const MIN_PASSWORD = 8;

export function Pronouns() {
  const mx = useClient();
  const userId = mx.session.userId!;
  const [saved, setSaved] = useState<string>();
  const [value, setValue] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string }>();

  useEffect(() => {
    fetchPronouns(mx, userId)
      .then((v) => {
        setSaved(v);
        setValue(v);
      })
      .catch(() =>
        setMessage({ ok: false, text: "Couldn't load your pronouns. Open this page again to retry." })
      );
  }, [mx, userId]);

  const save = async () => {
    setBusy(true);
    try {
      await setMyPronouns(mx, value);
      setSaved(value.trim());
      setMessage({ ok: true, text: value.trim() ? 'Saved.' : 'Removed.' });
    } catch (e) {
      setMessage({ ok: false, text: e instanceof Error ? e.message : String(e) });
    } finally {
      setBusy(false);
    }
  };

  const changed = saved !== undefined && value.trim() !== saved;

  return (
    <Box direction="Column" gap="100">
      <Text size="L400">Pronouns</Text>
      <SequenceCard className={SequenceCardStyle} variant="SurfaceVariant" direction="Column" gap="400">
        <SettingTile
          title="Shown on your profile card"
          description="Optional, e.g. he/him, she/her, they/them. Leave empty to show nothing."
        />
        <Box gap="200" alignItems="Center">
          <Box grow="Yes">
            <Input
              size="400"
              variant="Background"
              radii="300"
              placeholder="e.g. he/him"
              value={value}
              maxLength={PRONOUNS_MAX}
              disabled={saved === undefined || busy}
              onChange={(e) => {
                setValue(e.currentTarget.value);
                setMessage(undefined);
              }}
            />
          </Box>
          <Button
            size="400"
            radii="300"
            variant="Primary"
            disabled={!changed || busy}
            onClick={save}
            before={busy ? <Spinner size="100" variant="Primary" fill="Solid" /> : undefined}
          >
            <Text size="B400">Save</Text>
          </Button>
        </Box>
        {message && (
          <Text size="T200" style={{ color: message.ok ? color.Success.Main : color.Critical.Main }}>
            {message.text}
          </Text>
        )}
      </SequenceCard>
    </Box>
  );
}

export function ChangePassword() {
  const mx = useClient();
  const [busy, setBusy] = useState(false);
  const [logoutOthers, setLogoutOthers] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string }>();

  const submit: FormEventHandler<HTMLFormElement> = async (evt) => {
    evt.preventDefault();
    const form = evt.currentTarget;
    const current = (form.elements.namedItem('currentPassword') as HTMLInputElement).value;
    const next = (form.elements.namedItem('newPassword') as HTMLInputElement).value;
    const confirm = (form.elements.namedItem('confirmPassword') as HTMLInputElement).value;

    if (next.length < MIN_PASSWORD) {
      setMessage({ ok: false, text: `Use at least ${MIN_PASSWORD} characters.` });
      return;
    }
    if (next !== confirm) {
      setMessage({ ok: false, text: "The new passwords don't match." });
      return;
    }
    if (next === current) {
      setMessage({ ok: false, text: 'The new password is the same as the current one.' });
      return;
    }

    setBusy(true);
    setMessage(undefined);
    try {
      await changePassword(mx, current, next, logoutOthers);
      form.reset();
      setLogoutOthers(false);
      setMessage({
        ok: true,
        text: logoutOthers
          ? 'Password changed. Your other devices were signed out.'
          : 'Password changed.',
      });
    } catch (e) {
      setMessage({ ok: false, text: e instanceof Error ? e.message : String(e) });
    } finally {
      setBusy(false);
    }
  };

  return (
    <Box direction="Column" gap="100">
      <Text size="L400">Password</Text>
      <SequenceCard className={SequenceCardStyle} variant="SurfaceVariant" direction="Column" gap="400">
        <Box as="form" onSubmit={submit} direction="Column" gap="300">
          <Box direction="Column" gap="100">
            <Text size="T200">Current password</Text>
            <PasswordInput name="currentPassword" size="400" variant="Background" radii="300" autoComplete="current-password" required />
          </Box>
          <Box direction="Column" gap="100">
            <Text size="T200">New password</Text>
            <PasswordInput name="newPassword" size="400" variant="Background" radii="300" autoComplete="new-password" required />
          </Box>
          <Box direction="Column" gap="100">
            <Text size="T200">Confirm new password</Text>
            <PasswordInput name="confirmPassword" size="400" variant="Background" radii="300" autoComplete="new-password" required />
          </Box>
          <Box alignItems="Center" gap="200">
            <Checkbox
              checked={logoutOthers}
              onClick={() => setLogoutOthers((v) => !v)}
              size="50"
              variant="Primary"
              disabled={busy}
              aria-label="Sign out my other devices"
            />
            <Text
              size="T300"
              style={{ cursor: 'pointer' }}
              onClick={() => !busy && setLogoutOthers((v) => !v)}
            >
              Sign out my other devices
            </Text>
          </Box>
          {message && (
            <Text size="T200" style={{ color: message.ok ? color.Success.Main : color.Critical.Main }}>
              {message.text}
            </Text>
          )}
          <Box>
            <Button
              type="submit"
              size="400"
              radii="300"
              variant="Primary"
              disabled={busy}
              before={busy ? <Spinner size="100" variant="Primary" fill="Solid" /> : undefined}
              style={{ marginTop: config.space.S100 }}
            >
              <Text size="B400">Change password</Text>
            </Button>
          </Box>
        </Box>
      </SequenceCard>
    </Box>
  );
}

/** Admins only: makes a signup code that works for INVITE_MAX_AGE, then expires on its own. */
export function InviteCodes() {
  const mx = useClient();
  const [adminRoom, setAdminRoom] = useState<Room>();
  const [busy, setBusy] = useState(false);
  const [invite, setInvite] = useState<InviteCode>();
  const [message, setMessage] = useState<{ ok: boolean; text: string }>();

  useEffect(() => {
    findAdminRoom(mx).then(setAdminRoom);
  }, [mx]);

  if (!adminRoom) return null;

  const create = async () => {
    setBusy(true);
    setMessage(undefined);
    try {
      setInvite(await issueInviteCode(mx, adminRoom));
    } catch (e) {
      setInvite(undefined);
      setMessage({ ok: false, text: e instanceof Error ? e.message : String(e) });
    } finally {
      setBusy(false);
    }
  };

  const copy = (text: string, what: string) => {
    copyToClipboard(text);
    setMessage({ ok: true, text: `${what} copied.` });
  };

  const expires = invite?.expires?.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });

  return (
    <Box direction="Column" gap="100">
      <Text size="L400">Invite codes</Text>
      <SequenceCard className={SequenceCardStyle} variant="SurfaceVariant" direction="Column" gap="400">
        <SettingTile
          title="Invite a new friend"
          description={`Makes a signup code that works for ${INVITE_MAX_AGE.replace('h', ' hours')}, then stops working and is deleted. Anyone with the code can sign up until then, so send it only to the people you mean. Only admins see this.`}
        />
        {invite && (
          <Box direction="Column" gap="200">
            <Box gap="200" alignItems="Center" wrap="Wrap">
              <Text size="H4" style={{ fontFamily: 'monospace', userSelect: 'all' }}>
                {invite.code}
              </Text>
              {expires && <Text size="T200">expires at {expires}</Text>}
            </Box>
            <Box gap="200" wrap="Wrap">
              <Button size="300" radii="300" variant="Secondary" onClick={() => copy(invite.code, 'Code')}>
                <Text size="B300">Copy code</Text>
              </Button>
              <Button
                size="300"
                radii="300"
                variant="Secondary"
                onClick={() => copy(inviteLink(invite.code), 'Signup link')}
              >
                <Text size="B300">Copy signup link</Text>
              </Button>
            </Box>
          </Box>
        )}
        <Box>
          <Button
            size="400"
            radii="300"
            variant="Primary"
            disabled={busy}
            onClick={create}
            before={busy ? <Spinner size="100" variant="Primary" fill="Solid" /> : undefined}
          >
            <Text size="B400">{invite ? 'Make another code' : 'Create invite code'}</Text>
          </Button>
        </Box>
        {message && (
          <Text size="T200" style={{ color: message.ok ? color.Success.Main : color.Critical.Main }}>
            {message.text}
          </Text>
        )}
      </SequenceCard>
    </Box>
  );
}
