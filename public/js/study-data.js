(function(root){
 'use strict';
 function createCatalogClient(fetcher,{ttlMs=60000,timeoutMs=12000,now=Date.now}={}){
  let value=null,expires=0,pending=null,generation=0;
  async function json(url){
   const controller=new AbortController();const timer=setTimeout(()=>controller.abort(),timeoutMs);
   try {
    const response=await fetcher(url,{signal:controller.signal});
    if(!response.ok)throw Error('Studi temporaneamente non disponibili. Riprova tra poco.');
    return await response.json();
   }catch(error){if(controller.signal.aborted)throw Error('Il caricamento sta impiegando troppo tempo. Riprova.');throw error;}
   finally{clearTimeout(timer);}
  }
  return {
   async get(forceRefresh=false){
    if(!forceRefresh&&value&&now()<expires)return value;
    if(pending)return pending;
    const currentGeneration=generation,request=json('/api/studies/search');pending=request;
    try {const data=await request;if(currentGeneration===generation){value=data;expires=now()+ttlMs;}return data;}
    finally{if(pending===request)pending=null;}
   },
   invalidate(){generation++;value=null;expires=0;pending=null;},
   details(id){return json(`/api/studies/${encodeURIComponent(id)}/details`);}
  };
 }
 function matchesPatient(study,patientData){
                const clinicalAreaMatch = (study.clinical_areas || []).includes(
                    patientData.clinicalAreas,
                );
                const specificClinicalAreaMatch =
                    patientData.specificClinicalAreas === "" ||
                    !patientData.specificClinicalAreas ||
                    (study.specific_clinical_areas || []).includes(
                        patientData.specificClinicalAreas,
                    );
                const treatmentSettingMatch =
                    study.treatment_setting === patientData.treatmentSetting;
                let treatmentLineMatch = true;
                if (
                    patientData.treatmentSetting === "Metastatico" &&
                    patientData.treatmentLine !== null
                ) {
                    const minLine = study.min_treatment_line || 0;
                    const maxLine = study.max_treatment_line || 999;
                    treatmentLineMatch =
                        patientData.treatmentLine >= minLine &&
                        patientData.treatmentLine <= maxLine;
                }
                // Specifiche Ulteriori: se lo studio richiede specifiche ulteriori,
                // vengono verificate solo se il paziente ha inserito/selezionato una specifica nel form di ricerca.
                // Se il paziente NON specifica un valore (patientVal === undefined), lo studio viene comunque incluso.
                let furtherSpecificsMatch = true;
                let studyFS = study.further_specifics;
                if (typeof studyFS === "string") {
                    try { studyFS = JSON.parse(studyFS); } catch(e) { studyFS = {}; }
                }
                if (studyFS && typeof studyFS === "object" && Object.keys(studyFS).length > 0) {
                    furtherSpecificsMatch = Object.keys(studyFS).every(key => {
                        const studyVal = studyFS[key];
                        const patientVal = patientData.furtherSpecifics ? patientData.furtherSpecifics[key] : undefined;

                        // Se lo studio richiede un'istologia incompatibile con quella del paziente, lo studio non è idoneo
                        if (studyVal === true) {
                            if (key === "SCC" && patientData.furtherSpecifics?.ADK === true && !patientVal) return false;
                            if (key === "ADK" && patientData.furtherSpecifics?.SCC === true && !patientVal) return false;
                            if (key === "Duttale" && patientData.furtherSpecifics?.Lobulare === true && !patientVal) return false;
                            if (key === "Lobulare" && patientData.furtherSpecifics?.Duttale === true && !patientVal) return false;
                        }

                        // Se il paziente NON ha specificato nulla per questa opzione, non escludiamo lo studio
                        if (patientVal === undefined || patientVal === "" || patientVal === null) {
                            return true;
                        }

                        if (studyVal === true) {
                            // Booleano (es. ADK): se il paziente ha specificato la spunta, deve essere true
                            return patientVal === true;
                        }
                        if (typeof studyVal === "number") {
                            // Numerico legacy (es. PDL1 ≥ soglia dello studio)
                            return typeof patientVal === "number" && patientVal >= studyVal;
                        }
                        if (studyVal && typeof studyVal === "object") {
                            // Oggetto con operatore (es. { op: ">=", val: 50 }, { op: "<=", val: 1 }, { op: "range", min: 1, max: 49 })
                            if (typeof patientVal !== "number") return true;
                            if (studyVal.op === ">=") {
                                return studyVal.val !== undefined ? patientVal >= studyVal.val : true;
                            }
                            if (studyVal.op === "<=") {
                                return studyVal.val !== undefined ? patientVal <= studyVal.val : true;
                            }
                            if (studyVal.op === "range") {
                                const minOk = studyVal.min !== undefined ? patientVal >= studyVal.min : true;
                                const maxOk = studyVal.max !== undefined ? patientVal <= studyVal.max : true;
                                return minOk && maxOk;
                            }
                        }
                        return true;
                    });
                }
                return (
                    clinicalAreaMatch &&
                    specificClinicalAreaMatch &&
                    treatmentSettingMatch &&
                    treatmentLineMatch &&
                    furtherSpecificsMatch
                );

             }
 root.TrialsStudyData=Object.freeze({createCatalogClient,matchesPatient});
})(globalThis);
