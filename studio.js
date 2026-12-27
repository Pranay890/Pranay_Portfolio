(function () {
  'use strict';
  const api = window.portfolioContent;
  const $ = id => document.getElementById(id);
  const preview = $('preview');
  const sessionKey = 'pranay-portfolio-studio-session';
  let session;
  let recoverySession;
  let documents = {};
  let working;
  let saved;
  let publishedSnapshot;
  let active = api.groups[0].id;
  let busy = false;
  let previewTimer;
  let noticeTimer;

  const authViews = {
    login: {
      title: 'Sign in to your studio',
      copy: 'Use your portfolio editor account to manage what appears on the public site.'
    },
    forgot: {
      title: 'Reset your password',
      copy: 'Enter your portfolio editor email and we will send you a password reset link.'
    },
    reset: {
      title: 'Set a new password',
      copy: 'Choose a new password with at least 8 characters for your portfolio editor account.'
    }
  };

  function element(tag, text = '', className = '') {
    const node = document.createElement(tag);
    node.textContent = text;
    if (className) node.className = className;
    return node;
  }

  function notify(message) {
    clearTimeout(noticeTimer);
    $('notice').textContent = message;
    $('notice').hidden = false;
    noticeTimer = setTimeout(() => { $('notice').hidden = true; }, 6500);
  }

  function showAuthMessage(message, kind = 'error') {
    const node = $('auth-message');
    node.textContent = message;
    node.classList.toggle('success', kind === 'success');
    node.hidden = false;
  }

  function clearAuthMessage() {
    const node = $('auth-message');
    node.textContent = '';
    node.classList.remove('success');
    node.hidden = true;
  }

  function setAuthView(mode, { keepMessage = false, focus = false } = {}) {
    const view = authViews[mode] || authViews.login;
    $('login-title').textContent = view.title;
    $('login-copy').textContent = view.copy;
    $('login-form').hidden = mode !== 'login';
    $('forgot-form').hidden = mode !== 'forgot';
    $('reset-form').hidden = mode !== 'reset';
    if (!keepMessage) clearAuthMessage();
    if (focus) {
      const form = $(mode + '-form');
      form?.querySelector('input')?.focus();
    }
  }

  function remember(value) {
    if (value && !value.expires_at && value.expires_in) {
      value = { ...value, expires_at: Math.floor(Date.now() / 1000) + Number(value.expires_in) };
    }
    session = value;
    try {
      if (value) sessionStorage.setItem(sessionKey, JSON.stringify(value));
      else sessionStorage.removeItem(sessionKey);
    } catch {
      // The current page can still sign in when session storage is unavailable.
    }
  }

  async function token() {
    if (!session) throw new Error('Sign in to continue.');
    if (session.expires_at > Date.now() / 1000 + 60) return session.access_token;
    const refreshed = await api.request('/auth/v1/token?grant_type=refresh_token', {
      method: 'POST', body: { refresh_token: session.refresh_token }
    });
    remember(refreshed);
    return refreshed.access_token;
  }

  function updateStatus() {
    const changed = working && JSON.stringify(working) !== JSON.stringify(saved);
    const pending = working && JSON.stringify(working) !== JSON.stringify(publishedSnapshot);
    $('change-state').textContent = changed ? 'Unsaved changes' : pending ? 'Draft saved' : 'Published';
    $('save-draft').disabled = busy || !working || !changed;
    $('publish').disabled = busy || !working || !pending;
    $('sign-out').disabled = busy;
  }

  function editable(studio) {
    return studio?.version === 1 ? { version: 1, fields: studio.fields, lists: studio.lists } : null;
  }

  function updatePreview() {
    clearTimeout(previewTimer);
    previewTimer = setTimeout(() => {
      if (working) preview.contentWindow?.portfolioPage?.apply(working);
    }, 120);
    updateStatus();
  }

  function previewSection() {
    const frame = preview.contentWindow;
    const target = preview.contentDocument?.getElementById(active);
    if (target) frame.scrollTo({ top: frame.scrollY + target.getBoundingClientRect().top - 72, behavior: 'instant' });
  }

  function readPreview() {
    return new Promise((resolve, reject) => {
      preview.addEventListener('load', () => {
        const page = preview.contentWindow?.portfolioPage;
        if (page) resolve(page.baseline());
        else reject(new Error('The portfolio preview could not load. Refresh the studio and try again.'));
      }, { once: true });
      preview.src = '/?studio-preview=1';
    });
  }

  async function openWorkspace() {
    const access = await token();
    const membership = await api.request('/rest/v1/portfolio_admins?select=user_id&limit=1', { token: access });
    if (!membership?.length) throw new Error('This account does not have access to edit the portfolio.');
    const [draft, published, baseline] = await Promise.all([api.read('draft', access), api.read('published', access), readPreview()]);
    if (!draft || !published) throw new Error('The portfolio content records could not be loaded.');
    documents = { draft, published };
    const latest = (draft.studio?.savedAt || '') > (published.studio?.savedAt || '') ? draft.studio : published.studio;
    const previous = editable(latest);
    function withDefaults(content) {
      return { version: 1, fields: { ...baseline.fields, ...content?.fields }, lists: { ...baseline.lists, ...content?.lists } };
    }
    publishedSnapshot = withDefaults(editable(published.studio));
    working = withDefaults(previous);
    saved = structuredClone(working);
    $('workspace').hidden = false;
    $('sign-out').hidden = false;
    $('login').hidden = true;
    render();
    updatePreview();
  }

  function parseLines(value) {
    return value.split('\n').map(line => line.trim()).filter(Boolean);
  }

  function fieldControl(field, data, onChange = () => {}) {
    const label = element('label', field.label);
    const isList = ['lines', 'bullets', 'metrics'].includes(field.type);
    const multiline = isList || ['long', 'headline'].includes(field.type);
    const input = element(field.type === 'category' ? 'select' : multiline ? 'textarea' : 'input');
    if (field.type === 'category') {
      for (const [value, name] of [['aiml', 'GenAI and ML'], ['bi', 'BI and FinOps']]) {
        const option = element('option', name);
        option.value = value;
        input.append(option);
      }
    } else if (input.tagName === 'INPUT') {
      input.type = ['email', 'tel'].includes(field.type) ? field.type : 'text';
      if (['link', 'image'].includes(field.type)) input.inputMode = 'url';
    }

    const value = data[field.key];
    if (field.type === 'metrics') input.value = (value || []).map(metric => metric.val + ' | ' + metric.lbl).join('\n');
    else if (isList) input.value = (value || []).join('\n');
    else input.value = value || (field.type === 'category' ? 'aiml' : '');
    if (field.type === 'headline') input.placeholder = 'Use a new line for each line of the headline';
    if (isList) input.placeholder = field.type === 'metrics' ? 'One metric per line, for example 98% | Accuracy' : 'One item per line';
    if (field.type === 'link') input.placeholder = 'https://';

    function changed() {
      if (field.type === 'metrics') {
        const previous = data[field.key] || [];
        data[field.key] = parseLines(input.value).map((line, index) => {
          const [val, ...labelParts] = line.split('|');
          return { val: val.trim(), lbl: labelParts.join('|').trim(), accent: previous[index]?.accent ?? index === 0 };
        });
      } else if (isList) {
        data[field.key] = parseLines(input.value);
      } else {
        data[field.key] = input.value;
      }
      onChange();
      updatePreview();
    }
    input.addEventListener('input', changed);
    label.append(input);

    if (field.type !== 'image') return label;
    const imageControl = element('div', '', 'image-controls');
    const fileLabel = element('label', 'Upload image');
    const fileInput = element('input');
    fileInput.type = 'file';
    fileInput.accept = 'image/jpeg,image/png,image/webp';
    fileLabel.append(fileInput);
    imageControl.append(label, fileLabel, element('small', 'Uploads use public image URLs. Maximum 5 MB.'));
    fileInput.addEventListener('change', async () => {
      const file = fileInput.files[0];
      if (!file || busy) return;
      busy = true;
      fileInput.disabled = true;
      updateStatus();
      try {
        input.value = await api.upload(file, await token());
        changed();
        notify('Image uploaded. Save the draft or publish to keep this selection.');
      } catch (error) {
        notify(error.message);
      } finally {
        busy = false;
        fileInput.value = '';
        fileInput.disabled = false;
        updateStatus();
      }
    });
    return imageControl;
  }

  function action(label, handler, disabled = false) {
    const button = element('button', label, 'quiet');
    button.type = 'button';
    button.disabled = disabled;
    button.addEventListener('click', handler);
    return button;
  }

  function listControl(list) {
    const section = element('section', '', 'entry-list');
    section.append(element('h2', list.label));
    const entries = working.lists[list.key];
    const cards = element('div');
    let openId;

    function draw() {
      cards.replaceChildren();
      entries.forEach((entry, index) => {
        const item = element('details', '', 'entry');
        const summary = element('summary');
        function updateLabel() {
          summary.textContent = (entry.title || 'Untitled ' + list.singular) + (entry.visible === false ? ' (hidden)' : '');
        }
        updateLabel();
        item.open = entry.id === openId;
        const fields = element('div', '', 'fields');
        const visible = element('label', '', 'check');
        const checkbox = element('input');
        checkbox.type = 'checkbox';
        checkbox.checked = entry.visible !== false;
        checkbox.addEventListener('change', () => {
          entry.visible = checkbox.checked;
          updateLabel();
          updatePreview();
        });
        visible.append(checkbox, document.createTextNode('Show on portfolio'));
        fields.append(visible, ...list.fields.map(field => fieldControl(field, entry, updateLabel)));
        const tools = element('div', '', 'entry-tools');
        function move(to) {
          entries.splice(index, 1);
          entries.splice(to, 0, entry);
          openId = entry.id;
          draw();
          cards.querySelector('[open] summary')?.focus();
          updatePreview();
        }
        tools.append(action('Move up', () => move(index - 1), index === 0));
        tools.append(action('Move down', () => move(index + 1), index === entries.length - 1));
        tools.append(action('Remove', () => {
          if (!window.confirm('Remove this entry from the current edit?')) return;
          entries.splice(index, 1);
          draw();
          add.focus();
          updatePreview();
        }));
        fields.append(tools);
        item.append(summary, fields);
        cards.append(item);
      });
    }

    const add = action('Add ' + list.singular, () => {
      const entry = { id: crypto.randomUUID(), visible: true };
      for (const field of list.fields) {
        entry[field.key] = ['lines', 'bullets', 'metrics'].includes(field.type) ? [] : '';
      }
      if (list.key === 'projects') entry.group = 'aiml';
      entries.push(entry);
      openId = entry.id;
      draw();
      cards.querySelector('[open] summary')?.focus();
      updatePreview();
    });
    draw();
    section.append(cards, add);
    return section;
  }

  function render(focusTitle = false) {
    const group = api.groups.find(group => group.id === active);
    $('sections').replaceChildren(...api.groups.map(item => {
      const button = action(item.title, () => {
        active = item.id;
        render(true);
        previewSection();
      });
      if (item.id === active) button.setAttribute('aria-current', 'true');
      return button;
    }));
    const title = $('editor-title');
    title.textContent = group.title;
    if (focusTitle) {
      title.tabIndex = -1;
      title.focus();
    }
    const fields = element('div', '', 'fields');
    fields.append(...group.fields.map(field => fieldControl(field, working.fields)));
    $('editor-body').replaceChildren(fields, ...api.lists.filter(list => list.group === active).map(listControl));
  }

  function showSaveError(message = '') {
    const node = $('save-message');
    node.textContent = message;
    node.hidden = !message;
  }

  function validate(studio) {
    for (const group of api.groups) {
      for (const field of group.fields) validateField(field, studio.fields[field.key], group.title);
    }
    for (const list of api.lists) {
      for (const entry of studio.lists[list.key]) {
        if (entry.visible !== false && !entry.title?.trim()) throw new Error('Add a title for every visible ' + list.singular + '.');
        const context = entry.title?.trim() || list.label;
        for (const field of list.fields) validateField(field, entry[field.key], context);
      }
    }
  }

  function validateField(field, value, context = '') {
    const trimmed = typeof value === 'string' ? value.trim() : value;
    if (trimmed && ['link', 'image'].includes(field.type) && !api.safeUrl(trimmed, field.type === 'image')) {
      const prefix = context ? context + ': ' : '';
      throw new Error(prefix + field.label + ' needs a valid HTTPS URL' + (field.type === 'image' ? ' or a site image path.' : '.'));
    }
  }

  async function save(kind) {
    if (busy || !working) return;
    const snapshot = structuredClone(working);
    busy = true;
    showSaveError('');
    updateStatus();
    try {
      if (kind === 'published') validate(snapshot);
      const studio = { ...snapshot, revision: crypto.randomUUID(), savedAt: new Date().toISOString() };
      documents[kind] = await api.save(kind, documents[kind], studio, await token());
      if (kind === 'published') publishedSnapshot = snapshot;
      saved = snapshot;
      notify(kind === 'draft' ? 'Draft saved.' : 'Published. Refresh the public portfolio to see your changes.');
    } catch (error) {
      showSaveError(error.message);
      notify(error.message);
    } finally {
      busy = false;
      updateStatus();
    }
  }

  $('forgot-toggle').addEventListener('click', () => {
    const email = $('login-form').querySelector('[name="email"]').value.trim();
    if (email) $('forgot-form').querySelector('[name="email"]').value = email;
    setAuthView('forgot', { focus: true });
  });
  $('forgot-back').addEventListener('click', () => setAuthView('login', { focus: true }));
  $('reset-back').addEventListener('click', () => {
    recoverySession = null;
    setAuthView('login', { focus: true });
  });

  $('login-form').addEventListener('submit', async event => {
    event.preventDefault();
    const form = event.currentTarget;
    const button = form.querySelector('button[type="submit"]');
    const values = new FormData(form);
    clearAuthMessage();
    button.disabled = true;
    try {
      const signedIn = await api.request('/auth/v1/token?grant_type=password', {
        method: 'POST', body: { email: values.get('email').trim(), password: values.get('password') }
      });
      remember(signedIn);
      form.reset();
      await openWorkspace();
    } catch (error) {
      remember(null);
      showAuthMessage(error.message);
    } finally {
      button.disabled = false;
    }
  });

  $('forgot-form').addEventListener('submit', async event => {
    event.preventDefault();
    const form = event.currentTarget;
    const button = form.querySelector('button[type="submit"]');
    const email = new FormData(form).get('email').trim();
    const redirectTo = window.location.origin + window.location.pathname;
    clearAuthMessage();
    button.disabled = true;
    try {
      await api.request('/auth/v1/recover?redirect_to=' + encodeURIComponent(redirectTo), {
        method: 'POST', body: { email }
      });
      form.reset();
      showAuthMessage('If an account exists for that email, a password reset link has been sent. Open the link to choose a new password.', 'success');
    } catch (error) {
      showAuthMessage(error.message);
    } finally {
      button.disabled = false;
    }
  });

  $('reset-form').addEventListener('submit', async event => {
    event.preventDefault();
    const form = event.currentTarget;
    const button = form.querySelector('button[type="submit"]');
    const values = new FormData(form);
    const password = values.get('password');
    const confirmPassword = values.get('confirmPassword');
    clearAuthMessage();
    if (!recoverySession?.access_token) {
      setAuthView('forgot', { keepMessage: true, focus: true });
      showAuthMessage('Your password reset link has expired. Request a new link to continue.');
      return;
    }
    if (password.length < 8) {
      showAuthMessage('Choose a password with at least 8 characters.');
      return;
    }
    if (password !== confirmPassword) {
      showAuthMessage('Passwords do not match.');
      return;
    }
    button.disabled = true;
    let passwordUpdated = false;
    try {
      await api.request('/auth/v1/user', {
        method: 'PUT', token: recoverySession.access_token, body: { password }
      });
      passwordUpdated = true;
      const nextSession = recoverySession;
      recoverySession = null;
      remember(nextSession);
      form.reset();
      await openWorkspace();
      notify('Password updated.');
    } catch (error) {
      if (passwordUpdated) {
        remember(null);
        setAuthView('login', { keepMessage: true });
        showAuthMessage('Your password was updated, but this account could not open the studio: ' + error.message);
      } else {
        showAuthMessage(error.message);
      }
    } finally {
      button.disabled = false;
    }
  });

  $('save-draft').addEventListener('click', () => save('draft'));
  $('publish').addEventListener('click', () => save('published'));
  $('sign-out').addEventListener('click', async () => {
    if (JSON.stringify(working) !== JSON.stringify(saved) && !window.confirm('Sign out and discard unsaved changes?')) return;
    try {
      await api.request('/auth/v1/logout?scope=local', { method: 'POST', token: await token() });
    } catch {
      // Clear the session on this device even if the remote request fails.
    }
    remember(null);
    location.reload();
  });
  window.addEventListener('beforeunload', event => {
    if (!working || JSON.stringify(working) === JSON.stringify(saved)) return;
    event.preventDefault();
    event.returnValue = true;
  });

  function clearUrlAuthParams() {
    if (window.location.hash || window.location.search) {
      window.history.replaceState(null, '', window.location.pathname);
    }
  }

  async function handleRecoveryRedirect() {
    const hash = new URLSearchParams(window.location.hash.slice(1));
    const query = new URLSearchParams(window.location.search);
    const errorMessage = hash.get('error_description') || query.get('error_description') || hash.get('error') || query.get('error');
    if (errorMessage) {
      clearUrlAuthParams();
      setAuthView('forgot', { keepMessage: true });
      showAuthMessage(errorMessage);
      return true;
    }
    const type = hash.get('type') || query.get('type');
    const accessToken = hash.get('access_token');
    if (type === 'recovery' && accessToken) {
      const expiresIn = Number(hash.get('expires_in') || 3600);
      recoverySession = {
        access_token: accessToken,
        refresh_token: hash.get('refresh_token') || '',
        token_type: hash.get('token_type') || 'bearer',
        expires_in: expiresIn,
        expires_at: Number(hash.get('expires_at')) || Math.floor(Date.now() / 1000) + expiresIn
      };
      clearUrlAuthParams();
      setAuthView('reset', { focus: true });
      return true;
    }
    const tokenHash = query.get('token_hash');
    if (type === 'recovery' && tokenHash) {
      clearUrlAuthParams();
      try {
        const verified = await api.request('/auth/v1/verify', {
          method: 'POST', body: { token_hash: tokenHash, type: 'recovery' }
        });
        if (!verified?.access_token) {
          throw new Error('The password reset link could not be verified. Request a new link to continue.');
        }
        recoverySession = verified.expires_at ? verified : {
          ...verified,
          expires_at: Math.floor(Date.now() / 1000) + Number(verified.expires_in || 3600)
        };
        setAuthView('reset', { focus: true });
      } catch (error) {
        setAuthView('forgot', { keepMessage: true });
        showAuthMessage(error.message);
      }
      return true;
    }
    if (query.has('code')) {
      clearUrlAuthParams();
      setAuthView('forgot', { keepMessage: true });
      showAuthMessage('This recovery link uses a format the studio cannot verify directly. Request a new password reset link from this page.');
      return true;
    }
    return false;
  }

  handleRecoveryRedirect().then(handled => {
    if (handled) return;
    try { session = JSON.parse(sessionStorage.getItem(sessionKey) || 'null'); } catch { session = null; }
    if (session) {
      openWorkspace().catch(error => {
        remember(null);
        showAuthMessage(error.message);
      });
    }
  });
})();
