import FormData from 'form-data';
import { config } from '../../config/env.js';
import { zohoRequest } from './zohoClient.js';

// NOTE: endpoint shapes follow the WorkDrive v1 API docs; they are confirmed
// against the live account in Step 3 (connection tests).

const wdBase = () => `${config.zoho.apiDomain}/workdrive/api/v1`;
const JSON_API = { Accept: 'application/vnd.api+json', 'Content-Type': 'application/vnd.api+json' };

export async function createFolder(name, parentId = config.zoho.workdriveFolderId) {
  const res = await zohoRequest({
    method: 'POST',
    url: `${wdBase()}/files`,
    headers: JSON_API,
    data: { data: { attributes: { name, parent_id: parentId }, type: 'files' } },
  });
  return res.data?.data?.id;
}

// Moves a file to the WorkDrive trash (status 51). It can still be restored from the
// trash in WorkDrive for a while; it is not erased straight away.
export async function trashFile(resourceId) {
  await zohoRequest({
    method: 'PATCH',
    url: `${wdBase()}/files/${encodeURIComponent(resourceId)}`,
    headers: JSON_API,
    data: { data: { attributes: { status: '51' }, type: 'files' } },
  });
  return true;
}

// Uploads a buffer and returns the new file's resource id.
export async function uploadFile({ buffer, filename, parentId = config.zoho.workdriveFolderId, contentType }) {
  if (!parentId) throw new Error('ZOHO_WORKDRIVE_FOLDER_ID is not set');
  const form = new FormData();
  form.append('content', buffer, { filename, contentType: contentType || 'application/octet-stream' });
  const res = await zohoRequest({
    method: 'POST',
    url: `${wdBase()}/upload`,
    params: { parent_id: parentId, filename, 'override-name-exist': 'true' },
    headers: form.getHeaders(),
    data: form,
  });
  const item = res.data?.data?.[0]?.attributes;
  return item?.resource_id || item?.['resource_id'];
}

// Zoho rejects link names longer than ~50 characters ("Parameter length more than permitted"),
// and long video file names (e.g. ..._Warehouse.mp4) exceed that. The link name is only a label,
// so it is shortened; the file keeps its full name.
const MAX_LINK_NAME = 40;
export const linkLabel = (name) => {
  const base = String(name || 'link').replace(/\.mp4$/i, '');
  return [...base].slice(0, MAX_LINK_NAME).join('');
};

// Creates an external (public) view-only share link and returns its URL.
export async function createExternalLink(resourceId, name) {
  const linkName = linkLabel(name);
  const res = await zohoRequest({
    method: 'POST',
    url: `${wdBase()}/links`,
    headers: JSON_API,
    data: {
      data: {
        type: 'links',
        attributes: {
          resource_id: resourceId,
          link_name: linkName,
          request_user_data: false,
          allow_download: true,
          role_id: '34', // 34 = view only
        },
      },
    },
  });
  return res.data?.data?.attributes?.link;
}
