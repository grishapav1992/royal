import json,tempfile,unittest
from pathlib import Path
from unittest.mock import patch
import test_module_set_retention as base_tests
write,cleanup=base_tests.write,base_tests.cleanup

HOST='c'*40


class ModuleRestoreRetention(unittest.TestCase):
    """A module return to a retained package is accepted only when every link binds to the current host release."""

    def fixture(self,base):
        root=Path(base).resolve();live=root/'live';modules=root/'modules';release=root/'releases'/'fight-restore';backup=root/'backups'/'fight-restore'
        game='fight';version='1.0.0-0123456789ab'
        (live/'games/fight').mkdir(parents=True);write(live/'games/fight/package.json',{'gameId':game})
        (live/'games/fight/ui.ts').write_text('original ui');restored={'games/fight/ui.ts':cleanup.sha(live/'games/fight/ui.ts')}
        expected={'games/fight/ui.ts':'1'*64,'games/fight/arena.ts':'2'*64,'games/fight/package.json':cleanup.sha(live/'games/fight/package.json')}
        manifest=write(modules/game/'versions'/version/'manifest.json',{'gameId':game,'version':version})
        pointer=write(modules/game/'active.json',{'format':1,'gameId':game,'manifest':'/game-modules/'+game+'/versions/'+version+'/manifest.json','sha256':manifest})
        backup.mkdir(parents=True);archive=backup/'source.tgz';archive.write_bytes(b'archived redesign sources')
        before=write(release/'before.json',{'sourceCommit':HOST,'source':expected})
        (release/'publish.py').write_text('installer');wrapper=cleanup.sha(release/'publish.py')
        removed={'games/fight/arena.ts':'2'*64}
        write(release/'operator.json',{'release':release.name,'sourceCommit':HOST,'version':version,'manifestSha256':manifest,
            'pointerAfterSha256':pointer,'restored':restored,'removed':removed,
            'liveBefore':{'games/fight/ui.ts':'1'*64,'games/fight/arena.ts':'2'*64},'wrapperSha256':wrapper,'beforeSha256':before})
        write(release/'published.json',{'published':True,'release':release.name,'sourceCommit':HOST,'baseCommit':HOST,'restoredVersion':version,
            'module':{'gameId':game,'version':version,'verified':True,'published':True,'operation':'rollback','activeSha256':pointer},
            'backup':{'sourceArchive':str(archive),'sha256':cleanup.sha(archive)}})
        return {'root':root,'live':live,'modules':modules,'release':release,'archive':archive,'expected':expected,
                'restored':restored,'receipt':{'sourceCommit':HOST,'remoteMain':HOST}}

    def proof(self,f,name,actual,commit=HOST,receipt=None):
        with patch.object(cleanup,'RELEASES',f['root']/'releases'),patch.object(cleanup,'BACKUPS',f['root']/'backups'),\
             patch.object(cleanup,'LIVE',f['live']),patch.object(cleanup,'MODULES',f['modules']):
            return cleanup.module_restore_source_proof(name,actual,f['expected'],commit,receipt or f['receipt'])

    def test_restored_and_removed_sources_keep_the_restore_evidence(self):
        with tempfile.TemporaryDirectory() as base:
            f=self.fixture(base)
            proof=self.proof(f,'games/fight/ui.ts',f['restored']['games/fight/ui.ts'])
            self.assertIn(f['archive'],proof);self.assertIn(f['release']/'operator.json',proof)
            self.assertEqual(self.proof(f,'games/fight/arena.ts',None),proof)

    def test_unbound_restores_fail_closed(self):
        def edit(path,change):
            value=json.loads(path.read_text());change(value);return write(path,value)
        mutations={
            'other host commit':lambda f:None,
            'receipt without remote':lambda f:None,
            'changed live source':lambda f:(f['live']/'games/fight/ui.ts').write_text('unpublished'),
            'removed source is back':lambda f:(f['live']/'games/fight/arena.ts').write_text('back'),
            'newer pointer':lambda f:write(f['modules']/'fight/active.json',{'manifest':'other'}),
            'changed package manifest':lambda f:(f['modules']/'fight/versions/1.0.0-0123456789ab/manifest.json').write_text('{}'),
            'changed backup':lambda f:f['archive'].write_bytes(b'changed'),
            'changed snapshot':lambda f:(f['release']/'before.json').write_text('{}'),
            'started elsewhere':lambda f:edit(f['release']/'operator.json',lambda v:v['liveBefore'].update({'games/fight/ui.ts':'9'*64})),
            'install operation':lambda f:edit(f['release']/'published.json',lambda v:v['module'].update({'operation':'install'})),
            'other game owner':lambda f:write(f['live']/'games/fight/package.json',{'gameId':'other'}),
            'foreign path':lambda f:edit(f['release']/'operator.json',lambda v:(v['restored'].update({'src/main.ts':'0'*64}),v['liveBefore'].update({'src/main.ts':'0'*64}))),
        }
        for mutation,apply in mutations.items():
            with self.subTest(mutation=mutation),tempfile.TemporaryDirectory() as base:
                f=self.fixture(base);apply(f)
                commit='d'*40 if mutation=='other host commit' else HOST
                receipt={'sourceCommit':HOST} if mutation=='receipt without remote' else None
                if mutation=='other game owner':f['expected']['games/fight/package.json']=cleanup.sha(f['live']/'games/fight/package.json')
                self.assertIsNone(self.proof(f,'games/fight/ui.ts',f['restored']['games/fight/ui.ts'],commit,receipt))

    def test_application_sources_are_never_accepted(self):
        with tempfile.TemporaryDirectory() as base:
            f=self.fixture(base);self.assertIsNone(self.proof(f,'src/main.ts',None))


if __name__=='__main__':unittest.main()
