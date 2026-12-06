import { projectUrl, publishableKey } from './supabase-config.js';

const byId = (id) => document.getElementById(id);
const dialog = byId('manageDialog');
const login = byId('manageLogin');
const controls = byId('manageControls');
const photoForm = byId('managePhoto');
const openButton = byId('manageOpen');
const logout = byId('manageLogout');
const status = byId('manageStatus');
const bucket = 'oc-photos';
const extensions = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif' };
let adminId = null;
let client;
let sessionVersion = 0;

function message(text) {
  status.textContent = text;
}

function configured() {
  return !projectUrl.includes('YOUR-PROJECT') &&
    publishableKey.startsWith('sb_publishable_') &&
    !publishableKey.endsWith('REPLACE_ME');
}

openButton.onclick = () => {
  dialog.showModal();
};
byId('manageClose').onclick = () => dialog.close();

function result(response) {
  if (response.error) throw response.error;
  return response.data;
}

async function fetchRows(table, columns) {
  const rows = [];
  const size = 100;
  for (let offset = 0; ; offset += size) {
    const batch = result(await client.from(table).select(columns)
      .order('created_at').order('id').range(offset, offset + size - 1));
    rows.push(...batch);
    if (batch.length < size) return rows;
  }
}

async function refreshContent() {
  const [characters, photos] = await Promise.all([
    fetchRows('oc_managed_characters', 'id,name,english_name,description'),
    fetchRows('oc_managed_photos', 'character_id,object_path,caption')
  ]);
  const gallery = new Map();
  for (const photo of photos) {
    const image = client.storage.from(bucket).getPublicUrl(photo.object_path).data.publicUrl;
    if (!gallery.has(photo.character_id)) gallery.set(photo.character_id, []);
    gallery.get(photo.character_id).push({ image, caption: photo.caption });
  }
  window.managedPhotos = gallery;
  window.addManagedCharacters(characters.map((row) => {
    const id = 'db-' + row.id;
    const cover = gallery.get(id)?.[0]?.image;
    return {
      id, name: row.name, en: row.english_name, desc: row.description,
      thumb: cover, standing: cover ? [{ image: cover }] : []
    };
  }));
  const list = window.SITE.oc.list;
  const select = photoForm.elements.character;
  const selected = select.value;
  select.replaceChildren(...list.map((character, index) =>
    new Option(character.name, character.id || 'oc' + index)));
  if (Array.from(select.options).some((option) => option.value === selected)) select.value = selected;
  window.dispatchEvent(new Event('managed-content-loaded'));
}

async function applySession(session) {
  const version = ++sessionVersion;
  adminId = null;
  controls.hidden = true;
  login.hidden = Boolean(session);
  logout.hidden = !session;
  openButton.textContent = '관리자 로그인';
  if (!session) return;
  try {
    const admin = result(await client.from('oc_site_admins')
      .select('user_id').eq('user_id', session.user.id).maybeSingle());
    if (version !== sessionVersion) return;
    if (!admin) {
      message('관리자로 등록된 계정이 아닙니다.');
      controls.hidden = false;
      controls.querySelectorAll('form').forEach((form) => { form.hidden = true; });
      return;
    }
    adminId = admin.user_id;
    controls.querySelectorAll('form').forEach((form) => { form.hidden = false; });
    controls.hidden = false;
    openButton.textContent = '사이트 관리';
    message('');
  } catch (error) {
    if (version !== sessionVersion) return;
    controls.hidden = false;
    controls.querySelectorAll('form').forEach((form) => { form.hidden = true; });
    message('관리자 권한을 확인하지 못했습니다.');
    console.error(error);
  }
}

function handleForm(form, action, failure) {
  form.onsubmit = async (event) => {
    event.preventDefault();
    const button = form.querySelector('button');
    if (button.disabled) return;
    button.disabled = true;
    message('');
    try {
      await action(new FormData(form));
      form.reset();
    } catch (error) {
      console.error(error);
      message(error.userMessage || failure);
    } finally {
      button.disabled = false;
    }
  };
}

function inputError(text) {
  return Object.assign(new Error(text), { userMessage: text });
}

async function afterSave(success) {
  try {
    await refreshContent();
    message(success);
  } catch (error) {
    console.error(error);
    message(success + ' 화면을 갱신하려면 새로고침해 주세요.');
  }
}

async function initialize() {
  if (!configured()) {
    login.hidden = true;
    message('supabase-config.js에 프로젝트 URL과 Publishable key를 입력해 주세요.');
    return;
  }
  login.hidden = true;
  message('연결 중…');
  const { createClient } = await import('https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2/+esm');
  client = createClient(projectUrl, publishableKey);
  let lastUserId;
  client.auth.onAuthStateChange((_event, session) => {
    const userId = session?.user.id || null;
    if (userId === lastUserId) return;
    lastUserId = userId;
    setTimeout(() => applySession(session), 0);
  });
  message('');

  handleForm(login, async (fields) => {
    result(await client.auth.signInWithPassword({
      email: fields.get('email').trim(), password: fields.get('password')
    }));
  }, '로그인에 실패했습니다. 이메일과 비밀번호를 확인해 주세요.');

  logout.onclick = async () => {
    try {
      result(await client.auth.signOut({ scope: 'local' }));
      message('로그아웃했습니다.');
    } catch (error) {
      console.error(error);
      message('로그아웃에 실패했습니다.');
    }
  };

  handleForm(byId('manageCharacter'), async (fields) => {
    if (!adminId) throw inputError('관리자로 로그인해 주세요.');
    const name = fields.get('name').trim();
    if (!name) throw inputError('이름을 입력해 주세요.');
    result(await client.from('oc_managed_characters').insert({
      name, english_name: fields.get('english_name').trim(), description: fields.get('description').trim()
    }));
    await afterSave('인물을 저장했습니다.');
  }, '인물 저장에 실패했습니다.');

  handleForm(photoForm, async (fields) => {
    if (!adminId) throw inputError('관리자로 로그인해 주세요.');
    const file = fields.get('photo');
    const extension = extensions[file.type];
    if (!extension || !file.size || file.size > 5 * 1024 * 1024) {
      throw inputError('5MB 이하의 JPG, PNG, WEBP, GIF 파일을 선택해 주세요.');
    }
    const path = adminId + '/' + crypto.randomUUID() + '.' + extension;
    const storage = client.storage.from(bucket);
    result(await storage.upload(path, file, { contentType: file.type }));
    const { error } = await client.from('oc_managed_photos').insert({
      character_id: fields.get('character'), object_path: path, caption: fields.get('caption').trim()
    });
    if (error) {
      // Delete only after confirming an ambiguous response did not already save the row.
      const check = await client.from('oc_managed_photos').select('id').eq('object_path', path).maybeSingle();
      if (check.error) throw inputError('등록 결과를 확인할 수 없습니다. 새로고침으로 확인한 뒤 다시 시도해 주세요.');
      if (!check.data) {
        const cleanup = await storage.remove([path]);
        if (cleanup.error) console.error(cleanup.error);
        throw error;
      }
    }
    await afterSave('사진을 추가했습니다.');
  }, '사진 등록에 실패했습니다.');

  await refreshContent();
}

initialize().catch((error) => {
  console.error(error);
  message('Supabase에 연결하지 못했습니다. 프로젝트 설정을 확인해 주세요.');
});
