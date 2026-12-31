import { ObjectReader } from 'neurone/lib/utils';
// Spear: "Name or username" box with suggestions, shared by the invite dialog and the new direct
// message page. Suggests people you share rooms with plus the server's user directory (which
// continuwuity limits to people who share a room with you), matching display names and
// usernames, and accepts a bare username ("alice" -> @alice:<our server>) or a full user ID.
import React, {
  ChangeEventHandler,
  KeyboardEventHandler,
  RefObject,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { Box, config, Input, Menu, MenuItem, Scroll, Text, toRem } from 'folds';
import { isKeyHotkey } from 'is-hotkey';
import FocusTrap from 'focus-trap-react';
import { stopPropagation } from '../../utils/keyboard';
import { useDirectUsers } from '../../hooks/useDirectUsers';
import { getMxIdLocalPart, getMxIdServer, isUserId } from '../../utils/matrix';
import { useClient } from '../../hooks/useClient';

type Suggestion = { userId: string; name: string };
type DirectoryResult = { user_id: string; display_name?: string };
const LOCALPART_RE = /^[a-z0-9._=\-/]+$/;
const MAX_SUGGESTIONS = 20;

type UserSearchInputProps = {
  /** Which users may be suggested (e.g. not already in the room, not yourself). */
  include: (userId: string) => boolean;
  /** Called with the chosen/typed user ID, or undefined while the text isn't one. */
  onUserId: (userId: string | undefined) => void;
  inputRef?: RefObject<HTMLInputElement>;
  name?: string;
  placeholder?: string;
  variant?: 'Background' | 'SurfaceVariant';
  size?: '400' | '500';
  radii?: '300' | '400';
  disabled?: boolean;
  autoFocus?: boolean;
  defaultValue?: string;
};

export function UserSearchInput({
  include,
  onUserId,
  inputRef: externalRef,
  name = 'userIdInput',
  placeholder = 'Start typing a name…',
  variant = 'Background',
  size = '500',
  radii,
  disabled,
  autoFocus,
  defaultValue,
}: UserSearchInputProps) {
  const mx = useClient();
  const ownRef = useRef<HTMLInputElement>(null);
  const inputRef = externalRef ?? ownRef;
  const directUsers = useDirectUsers();
  const [term, setTerm] = useState('');
  const [suggestions, setSuggestions] = useState<Suggestion[]>([]);

  // Users we already know locally: DM partners and members of rooms we're in.
  const [members, setMembers] = useState(new Map<string, string>());
  useEffect(() => {
    let active = true;
    mx.storage.joinRoomMember.read.getAll().then((items) => {
      if (!active) return;
      const names = new Map<string, string>();
      items.forEach(({ userId, event }) => {
        const name = ObjectReader.string(event.content, 'displayname');
        names.set(userId, typeof name === 'string' ? name : getMxIdLocalPart(userId) ?? userId);
      });
      setMembers(names);
    });
    return () => { active = false; };
  }, [mx]);
  const knownUsers = useMemo(() => {
    const names = new Map(members);
    directUsers.forEach((id) => {
      if (!names.has(id)) names.set(id, getMxIdLocalPart(id) ?? id);
    });
    return names;
  }, [members, directUsers]);

  useEffect(() => {
    const q = term.toLowerCase();
    if (!q) {
      setSuggestions([]);
      return undefined;
    }
    const matches = (userId: string, n: string) =>
      n.toLowerCase().includes(q) || (getMxIdLocalPart(userId) ?? '').includes(q);

    const merged = new Map<string, string>();
    knownUsers.forEach((n, userId) => {
      if (include(userId) && matches(userId, n)) merged.set(userId, n);
    });
    const show = () =>
      setSuggestions(
        [...merged]
          .map(([userId, n]) => ({ userId, name: n }))
          .sort((a, b) => a.name.localeCompare(b.name))
          .slice(0, MAX_SUGGESTIONS)
      );
    show();

    // Then ask the server, debounced so we don't query on every keystroke.
    let cancelled = false;
    const timer = window.setTimeout(() => {
      fetch(new URL('/_matrix/client/v3/user_directory/search', mx.session.baseUrl), {
        method: 'POST',
        headers: { Authorization: 'Bearer ' + mx.session.accessToken, 'Content-Type': 'application/json' },
        body: JSON.stringify({ search_term: term, limit: MAX_SUGGESTIONS }),
      }).then((res) => res.json())
        .then(({ results }: { results: DirectoryResult[] }) => {
          if (cancelled) return;
          results.forEach((r: DirectoryResult) => {
            if (include(r.user_id)) {
              merged.set(r.user_id, r.display_name || getMxIdLocalPart(r.user_id) || r.user_id);
            }
          });
          show();
        })
        .catch(() => undefined);
    }, 250);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [term, knownUsers, include, mx]);

  const resetSearch = () => {
    setTerm('');
    setSuggestions([]);
  };

  const handleChange: ChangeEventHandler<HTMLInputElement> = (evt) => {
    const value = evt.currentTarget.value.trim();
    if (isUserId(value)) {
      onUserId(value);
      resetSearch();
      return;
    }
    const bare = value.startsWith('@') ? value.slice(1) : value;
    const lower = bare.toLowerCase();
    onUserId(LOCALPART_RE.test(lower) ? `@${lower}:${getMxIdServer(mx.session.userId)}` : undefined);
    setTerm(bare);
  };

  const choose = (userId: string) => {
    if (inputRef.current) {
      inputRef.current.value = userId;
      inputRef.current.focus();
    }
    onUserId(userId);
    resetSearch();
  };

  const handleKeyDown: KeyboardEventHandler<HTMLInputElement> = (evt) => {
    if (isKeyHotkey('escape', evt)) {
      resetSearch();
      return;
    }
    if (isKeyHotkey('tab', evt) && suggestions.length > 0) {
      evt.preventDefault();
      choose(suggestions[0].userId);
    }
  };

  return (
    <div>
      <Input
        size={size}
        radii={radii}
        ref={inputRef}
        onChange={handleChange}
        onKeyDown={handleKeyDown}
        placeholder={placeholder}
        name={name}
        variant={variant}
        disabled={disabled}
        autoFocus={autoFocus}
        defaultValue={defaultValue}
        autoComplete="off"
        required
      />
      {suggestions.length > 0 && (
        <FocusTrap
          focusTrapOptions={{
            initialFocus: false,
            onDeactivate: resetSearch,
            returnFocusOnDeactivate: false,
            clickOutsideDeactivates: true,
            allowOutsideClick: true,
            isKeyForward: (evt: KeyboardEvent) => isKeyHotkey('arrowdown', evt),
            isKeyBackward: (evt: KeyboardEvent) => isKeyHotkey('arrowup', evt),
            escapeDeactivates: stopPropagation,
          }}
        >
          <Box style={{ position: 'relative' }}>
            <Menu style={{ position: 'absolute', top: 0, zIndex: 1, width: '100%' }}>
              <Scroll size="300" style={{ maxHeight: toRem(220) }}>
                <div style={{ padding: config.space.S100 }}>
                  {suggestions.map(({ userId, name: n }) => (
                    <MenuItem
                      key={userId}
                      type="button"
                      size="300"
                      variant="Surface"
                      radii="300"
                      onClick={() => choose(userId)}
                      after={
                        <Text size="T200" truncate>
                          @{getMxIdLocalPart(userId)}
                        </Text>
                      }
                      disabled={disabled}
                    >
                      <Box grow="Yes">
                        <Text size="T300" truncate>
                          <b>{n}</b>
                        </Text>
                      </Box>
                    </MenuItem>
                  ))}
                </div>
              </Scroll>
            </Menu>
          </Box>
        </FocusTrap>
      )}
    </div>
  );
}
