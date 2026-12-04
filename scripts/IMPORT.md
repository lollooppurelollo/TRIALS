# Importazione documentale TRIALS

L'importatore è un comando esterno al sito. Non aggiunge pulsanti o flussi di importazione all'interfaccia.

Richiede Node.js e un bundle JSON revisionato rispetto ai documenti. La password di modifica deve essere presente nella variabile d'ambiente `TRIALS_EDIT_PASSWORD`; non viene salvata nei file.

```powershell
node scripts/import-studies.mjs --input percorso/bundle.json
node scripts/import-studies.mjs --input percorso/bundle.json --pilot CHIAVE_STUDIO --apply
node scripts/import-studies.mjs --input percorso/bundle.json --after-pilot --apply
node --test scripts/import-studies.test.mjs
```

Senza `--apply` viene prodotto un piano. La prova completa sullo studio pilota e la sua rilettura devono precedere il lotto. `--state` consente di scegliere la cartella del registro; `--base` cambia il sito di destinazione.

Ogni elemento di `studies` contiene `source_key`, `study`, `sources`, `arms`, `events`, `attachments`, `notes` e `ambiguities`. `blocked` impedisce l'importazione di una fonte incompleta o di un'identità ambigua. Le fonti devono avere nome e SHA-256; ogni allegato richiede percorso, nome univoco, MIME e SHA-256 dei byte preparati. `field: protocol_pdf` e `field: study_schema` individuano i due allegati dedicati; gli altri rimangono allegati aggiuntivi. I documenti clinici e i bundle non vanno pubblicati nel repository.

I valori amministrativi vanno trascritti dalla fonte concordata: i numeri mancanti restano mancanti e lo zero esplicito rimane zero. I criteri devono conservare sottocondizioni e unità originali. Le X di un calendario richiedono la verifica delle note, delle colonne di istruzioni e del braccio. Mesi di calendario, giorni lavorativi e scadenze relative a progressione, chirurgia o ultima dose vanno descritti nelle note quando non hanno una data assoluta determinabile. Un evento descrittivo usa `one_shot: true`, `at_day: null`, note complete e indicazioni che iniziano con `Programmazione dal protocollo:`. I giorni numerici del sito sono 1-based.

Il registro conserva un backup iniziale completo, gli ID assegnati, le impronte del payload e le riletture. Le corrispondenze multiple vengono bloccate; i valori locali non vuoti vengono conservati e le differenze segnalate. Non si ripete alla cieca un POST con esito incerto. Un secondo passaggio sullo stesso bundle controlla i risultati senza ricreare gli studi.

Per revisionare dati già importati dopo una nuova verifica documentale:

```powershell
node scripts/revise-import.mjs --previous percorso/precedente.json --input percorso/revisionato.json
node scripts/revise-import.mjs --previous percorso/precedente.json --input percorso/revisionato.json --pilot CHIAVE_STUDIO --apply
node scripts/revise-import.mjs --previous percorso/precedente.json --input percorso/revisionato.json --apply
```

La revisione modifica soltanto eventi riconosciuti dall'impronta del precedente import, conserva gli eventi aggiunti localmente e blocca modifiche concorrenti o cancellazioni in presenza di override. Prima di ogni revisione conserva studio, eventi, override e piano delle operazioni. I campi e i bracci possono essere corretti soltanto se corrispondono ancora alla versione precedente. Dopo il salvataggio vengono riletti e confrontati campi, bracci ed eventi. Un'interruzione si riprende dallo stesso input e dallo stesso registro.

La verifica di presenza degli allegati della CLI va completata con il confronto documentale dei PDF riletti: numero di pagine, testo e resa di ogni pagina. La compressione deve mantenere leggibilità e qualità; gli originali firmati o protetti si conservano senza riscriverli. Una conversione di lettura non sostituisce il documento originale.
