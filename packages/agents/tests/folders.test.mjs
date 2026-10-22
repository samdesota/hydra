import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, mkdir, rm} from 'node:fs/promises';
import {tmpdir, homedir} from 'node:os';
import path from 'node:path';
import {createRequests} from '../server/requests.mjs';
test('folder search filters before limiting and exposes home/parent navigation', async t => {
  const directory = await mkdtemp(path.join(tmpdir(),'hydra-folder-search-'));
  t.after(()=>rm(directory,{recursive:true,force:true}));
  await Promise.all([...Array.from({length:205},(_,i)=>`project-${i}`),'.hidden'].map(name=>mkdir(path.join(directory,name))));
  const request=createRequests({},{});
  const route='/folders?path='+encodeURIComponent(directory);
  const all=await request({path:route});
  assert.equal(all.children.length,200);assert.equal(all.total,205);assert.equal(all.home,homedir());assert.equal(all.parent,path.dirname(all.path));
  assert.deepEqual((await request({path:route+'&q=PROJECT-204'})).children,['project-204']);
  assert.deepEqual((await request({path:route+'&q=.hid'})).children,['.hidden']);
  assert.deepEqual((await request({path:route+'&q=not-found'})).children,[]);
  await assert.rejects(request({path:'/folders?path='+encodeURIComponent(path.join(directory,'missing'))}));
});
