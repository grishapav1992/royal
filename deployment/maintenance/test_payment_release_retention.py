import hashlib,json,shutil,subprocess,tarfile,tempfile,unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch
import test_module_set_retention as base_tests
write,cleanup=base_tests.write,base_tests.cleanup

GAME,FIRST='sha256:'+'a'*64,'sha256:'+'0'*64
DEPOSITS,APP,ADDED='server/chain-gateway/deposits.ts','server/payments/app.ts','server/chain-gateway/added.ts'
text=lambda value:hashlib.sha256(value.encode()).hexdigest()


class PaymentReleaseRetention(unittest.TestCase):
    """A source of the running payment service is accepted only when every link leads back to the current host release."""

    def fixture(self,base):
        root=Path(base).resolve();f=SimpleNamespace(root=root,live=root/'live',image=FIRST,commit='0'*40,health='healthy',steps=0)
        f.sources={DEPOSITS:'old deposits',APP:'old app','server/index.ts':'game'}
        for name,value in f.sources.items(): self.put(f.live/name,value)
        f.expected={name:text(value) for name,value in f.sources.items()}
        (root/'releases').mkdir();(root/'backups').mkdir()
        return f

    @staticmethod
    def put(path,value):
        path.parent.mkdir(parents=True,exist_ok=True);path.write_text(value)

    def release(self,f,name,new):
        """What install.py of a cashier release kit leaves on the server."""
        f.steps+=1;image,commit='sha256:'+str(f.steps)*64,str(f.steps)*40
        folder,backup=f.root/'releases'/name,f.root/'backups'/name
        before={n:text(v) for n,v in f.sources.items()}
        for n in new:
            if n in f.sources: self.put(backup/'source'/n,f.sources[n])
        (backup/'source').mkdir(parents=True,exist_ok=True)
        with tarfile.open(backup/'source.tgz','w:gz') as archive: archive.add(backup/'source',arcname='source')
        self.put(backup/'payments.dump','money');self.put(folder/'payments.js','program '+name);self.put(folder/'install.py','installer')
        changed={n:text(v) for n,v in new.items()}
        write(folder/'install-manifest.json',{'release':name,'sourceCommit':commit,'projectionSha256':'e'*64,'payments':text('program '+name),'changed':changed,
            'helpers':{'install.py':text('installer')},'before':{'source':before,'services':{'/royal-payments-1':{'image':f.image},'/royal-game-1':{'image':GAME}}}})
        write(folder/'published.json',{'release':name,'sourceCommit':commit,'image':image,'published':True,'changedSources':sorted(changed),'sourceBackupSha256':cleanup.sha(backup/'source.tgz')})
        write(folder/'installer-github.json',{'sourceCommit':commit,'onOriginMain':True,'originMain':commit,'projectionSha256':'e'*64})
        write(folder/'build-runtime.json',{'image':image,'program':{'dist-server/payments.js':text('program '+name)}})
        for n,v in new.items(): self.put(f.live/n,v);f.sources[n]=v
        f.image,f.commit=image,commit
        return folder

    def proof(self,f,name,game=GAME):
        def docker(kind,identity):
            if (kind,identity)!=('container','royal-payments-1') or not f.image: raise subprocess.CalledProcessError(1,'docker')
            return {'Image':f.image,'State':{'Status':'running','Health':{'Status':f.health}},'Config':{'Labels':{'org.opencontainers.image.revision':f.commit}}}
        with patch.object(cleanup,'RELEASES',f.root/'releases'),patch.object(cleanup,'BACKUPS',f.root/'backups'),\
             patch.object(cleanup,'LIVE',f.live),patch.object(cleanup,'docker_object',docker):
            return cleanup.payment_source_proof(name,cleanup.sha(f.live/name),f.expected,game)

    def test_the_running_release_keeps_the_evidence_its_rollback_needs(self):
        with tempfile.TemporaryDirectory() as base:
            f=self.fixture(base);folder=self.release(f,'cashier-one',{DEPOSITS:'new deposits',ADDED:'added'})
            proof=self.proof(f,DEPOSITS);backup=f.root/'backups/cashier-one'
            for path in [folder/'install-manifest.json',folder/'published.json',folder/'install.py',backup/'source.tgz',backup/'source'/DEPOSITS]: self.assertIn(path,proof)
            self.assertTrue(all(path.is_file() for path in proof))
            self.assertNotIn(backup/'payments.dump',proof,'the copy of the money keeps its own protection')

    def test_releases_in_a_row_are_followed_back_to_the_host_release(self):
        with tempfile.TemporaryDirectory() as base:
            f=self.fixture(base);first=self.release(f,'cashier-one',{DEPOSITS:'new deposits'});second=self.release(f,'cashier-two',{APP:'new app'})
            self.assertIn(first/'published.json',self.proof(f,DEPOSITS));self.assertIn(second/'published.json',self.proof(f,DEPOSITS))
            self.assertNotIn(first/'published.json',self.proof(f,APP))
            third=self.release(f,'cashier-three',{DEPOSITS:'newer deposits'})
            self.assertEqual({p.parent for p in self.proof(f,DEPOSITS) if p.name=='published.json'},{first,second,third})
            shutil.rmtree(second);self.assertIsNone(self.proof(f,DEPOSITS),'a gap in the row')

    def test_unbound_releases_fail_closed(self):
        def edit(name,change):
            def apply(f):
                path=f.root/'releases/cashier-one'/name;value=json.loads(path.read_text());change(value);write(path,value)
            return apply
        def outside(name):
            def apply(f):
                self.put(f.live/name,'live')
                edit('install-manifest.json',lambda v:v['changed'].update({name:text('live')}))(f)
                edit('published.json',lambda v:v.update(changedSources=sorted([*v['changedSources'],name])))(f)
            return apply
        def archive(f):
            path=f.root/'backups/cashier-one/source.tgz'
            with tarfile.open(path,'w:gz'): pass
            edit('published.json',lambda v:v.update(sourceBackupSha256=cleanup.sha(path)))(f)
        def linked(f):
            path=f.live/DEPOSITS;self.put(f.root/'elsewhere','new deposits');path.unlink();path.symlink_to(f.root/'elsewhere')
        mutations={
            'an edit by hand':lambda f:self.put(f.live/DEPOSITS,'by hand'),
            'another source of the release is not live':lambda f:self.put(f.live/ADDED,'by hand'),
            'a link instead of the source':linked,
            'another payment image runs':lambda f:setattr(f,'image','sha256:'+'9'*64),
            'another commit runs':lambda f:setattr(f,'commit','9'*40),
            'no payment container':lambda f:setattr(f,'image',None),
            'an unhealthy payment container':lambda f:setattr(f,'health','unhealthy'),
            'not published':edit('published.json',lambda v:v.update(published=False)),
            'other named sources':edit('published.json',lambda v:v.update(changedSources=[DEPOSITS])),
            'other receipt commit':edit('installer-github.json',lambda v:v.update(sourceCommit='9'*40)),
            'not on origin/main':edit('installer-github.json',lambda v:v.update(onOriginMain=False)),
            'other projection':edit('installer-github.json',lambda v:v.update(projectionSha256='9'*64)),
            'other built program':edit('build-runtime.json',lambda v:v['program'].update({'dist-server/payments.js':'9'*64})),
            'changed program':lambda f:self.put(f.root/'releases/cashier-one/payments.js','other'),
            'changed installer':lambda f:self.put(f.root/'releases/cashier-one/install.py','other'),
            'started on another host release':edit('install-manifest.json',lambda v:v['before']['services']['/royal-game-1'].update(image='sha256:'+'9'*64)),
            'the host release expects other sources':lambda f:f.expected.update({DEPOSITS:'9'*64}),
            'other sources recorded than saved':edit('install-manifest.json',lambda v:v['before']['source'].update({DEPOSITS:'9'*64})),
            'a source of a game':outside('games/fight/ui.ts'),
            'a path outside the application':outside('server/../compose.yaml'),
            'a missing backup':lambda f:(f.root/'backups/cashier-one/source.tgz').unlink(),
            'an empty backup':archive,
            'changed rollback sources':lambda f:self.put(f.root/'backups/cashier-one/source'/DEPOSITS,'other'),
            'no release evidence':lambda f:(f.root/'releases/cashier-one/install-manifest.json').unlink(),
            'the same image twice':lambda f:shutil.copytree(f.root/'releases/cashier-one',f.root/'releases/cashier-copy'),
        }
        for mutation,apply in mutations.items():
            with self.subTest(mutation=mutation),tempfile.TemporaryDirectory() as base:
                f=self.fixture(base);self.release(f,'cashier-one',{DEPOSITS:'new deposits',ADDED:'added'})
                self.assertTrue(self.proof(f,DEPOSITS));apply(f);self.assertIsNone(self.proof(f,DEPOSITS))

    def test_other_host_releases_and_files_are_never_accepted(self):
        with tempfile.TemporaryDirectory() as base:
            f=self.fixture(base);self.release(f,'cashier-one',{DEPOSITS:'new deposits'})
            self.assertIsNone(self.proof(f,DEPOSITS,game='sha256:'+'9'*64))
            self.put(f.live/'server/index.ts','by hand');self.assertIsNone(self.proof(f,'server/index.ts'),'a source the release did not name')
            self.put(f.live/'games/fight/ui.ts','game');self.assertIsNone(self.proof(f,'games/fight/ui.ts'))

    def test_the_hourly_job_itself_goes_on_after_a_payment_release_and_stops_at_a_hand_edit(self):
        class Accepted(Exception): pass
        with tempfile.TemporaryDirectory() as base:
            f=self.fixture(base);self.release(f,'cashier-one',{DEPOSITS:'new deposits'})
            host,backup,commit=f.root/'releases/host-one',f.root/'backups/host-one','d'*40;before={n:h for n,h in f.expected.items()}
            backup.mkdir();self.put(backup/'index.html','page');self.put(host/'deploy.py','deploy');self.put(host/'snapshot.py','snapshot')
            (backup/'saved').mkdir();self.put(backup/'saved/server/index.ts','game')
            with tarfile.open(backup/'source.tgz','w:gz') as archive: archive.add(backup/'saved/server/index.ts',arcname='server/index.ts')
            write(host/'install-manifest.json',{'release':'host-one','sourceCommit':commit,'changed':{'server/index.ts':before['server/index.ts']},
                'before':{'source':before,'program':{'dist/index.html':text('page')},'preparedImage':'sha256:'+'8'*64},
                'helperSha256':text('deploy'),'snapshotSha256':text('snapshot')})
            write(host/'build-result.json',{'image':GAME,'sourceBackupSha256':cleanup.sha(backup/'source.tgz')})
            write(host/'published.json',{'published':True,'runningImage':GAME});write(host/'release-github.json',{'sourceCommit':commit,'remoteMain':commit})
            def docker(kind,identity):
                if kind=='container': return {'Image':f.image,'State':{'Status':'running','Health':{'Status':'healthy'}},'Config':{'Labels':{'org.opencontainers.image.revision':f.commit}}}
                if identity==GAME: return {'Id':GAME,'RepoTags':['royal-game:latest'],'Config':{'Labels':{'org.opencontainers.image.revision':commit}}}
                raise Accepted  # The rollback image is asked for only after every source was accepted.
            with patch.object(cleanup,'RELEASES',f.root/'releases'),patch.object(cleanup,'BACKUPS',f.root/'backups'),patch.object(cleanup,'LIVE',f.live),\
                 patch.object(cleanup,'docker_object',docker),patch.object(cleanup,'healthy',lambda:{'Image':GAME}):
                with self.assertRaises(Accepted): cleanup.recovery('host-one')
                self.put(f.live/DEPOSITS,'by hand')
                with self.assertRaisesRegex(RuntimeError,'Live source differs.*deposits'): cleanup.recovery('host-one')


if __name__=='__main__':unittest.main()
