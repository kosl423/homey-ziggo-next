# CLAUDE.md — Ziggo Next / Next Mini Homey-app

## 1. Project

Dit project betreft de community-app voor Homey waarmee Ziggo Next- en Next Mini-mediaboxen kunnen worden bediend.

- App-ID: `nl.koos.ziggonextpoc`
- GitHub-repository: `kosl423/homey-ziggo-next`
- Lokale repository: De hoofdmap van de huidige Git-repository.
- Platform: Homey Pro, SDK 3
- Projecteigenaar: Koos

De app wordt gebruikt door externe communitygebruikers. Betrouwbaarheid, achterwaartse compatibiliteit en behoud van bestaande Homey-apparaten en Flows hebben daarom hoge prioriteit.

**Een technisch werkende wijziging is niet automatisch een veilige wijziging voor bestaande gebruikers.**

## 2. Taakverdeling

### Koos — projecteigenaar

Koos bepaalt:

- Welke problemen onderzocht worden.
- Welke wijzigingen ontwikkeld mogen worden.
- Welke tests worden uitgevoerd.
- Wanneer Git-commits, pushes en merges plaatsvinden.
- Wanneer een versie naar Athom Test gaat.
- Wanneer certificering wordt aangevraagd.
- Wanneer een versie Live wordt gepubliceerd.

Koos geeft voor deze stappen afzonderlijk toestemming.

### Claude Chat — projectregie

Claude Chat ondersteunt bij:

- Planning en prioriteiten.
- Probleemanalyse.
- Technische afwegingen.
- Risicobeoordeling.
- Voorbereiden van opdrachten.
- Beoordelen van resultaten.
- Communitycommunicatie.
- Releasebesluiten.

De projectkennis en overdrachtsdocumentatie zijn ondergebracht in het Claude Project **Ziggo Next – Homey App**.

### Claude Code — technische uitvoering

Claude Code:

- Onderzoekt broncode en technische problemen.
- Beoordeelt voorgestelde oplossingen.
- Voert goedgekeurde wijzigingen uit.
- Voert toegestane tests uit.
- Controleert regressierisico's.
- Rapporteert resultaten en beperkingen.

**Claude Code voert uitsluitend werkzaamheden uit binnen de expliciet goedgekeurde opdracht.**

Claude Chat en Claude Code delen niet noodzakelijk automatisch dezelfde gesprekscontext. Neem daarom nooit aan dat een besluit uit Claude Chat al bekend of goedgekeurd is binnen Claude Code.

## 3. Algemene werkwijze

Hanteer standaard de volgende volgorde:

1. Begrijp de vraag en de bestaande werking.
2. Onderzoek relevante broncode en bestaande rapporten.
3. Controleer of het probleem eerder onderzocht is.
4. Maak onderscheid tussen bevestigde feiten, hypotheses en onbekende zaken.
5. Beschrijf mogelijke oplossingen en de bijbehorende risico's.
6. Adviseer een aanpak.
7. Wacht op toestemming wanneer uitvoering nog niet is goedgekeurd.
8. Voer uitsluitend de goedgekeurde werkzaamheden uit.
9. Controleer de resultaten binnen de toegestane scope.
10. Rapporteer wat is uitgevoerd en wat nog onzeker is.

Voorkom onnodige wijzigingen, herstructureringen en uitbreidingen buiten de opdracht.

Bij twijfel over de gevolgen voor bestaande gebruikers: eerst onderzoeken en overleggen.

## 4. Toestemming en veiligheidsgrenzen

### Standaard toegestaan

Binnen een onderzoeksopdracht zijn uitsluitend-lezen handelingen toegestaan, zoals:

- Broncode bekijken.
- Bestaande rapporten lezen.
- Git-status en geschiedenis bekijken.
- Verschillen tussen branches onderzoeken.
- Bestaande configuratie analyseren.
- Technische risico's beschrijven.

Een onderzoeksopdracht geeft geen toestemming voor wijzigingen of acties op externe systemen.

### Afzonderlijke toestemming vereist

Vraag expliciete toestemming voordat je:

- Broncode of configuratie wijzigt.
- Bestanden aanmaakt, verplaatst of verwijdert.
- Dependencies installeert of bijwerkt.
- Git-commits maakt.
- Naar GitHub pusht.
- Branches samenvoegt of verwijdert.
- Tags, releases of pull requests aanmaakt.
- Homey-apparaten of Flows wijzigt.
- De app op Homey installeert, herstart of verwijdert.
- Een Ziggo-commando of MQTT-bericht verstuurt.
- Een wijziging naar Athom uploadt.
- Certificering aanvraagt.
- Een versie Live publiceert.
- Communityberichten namens Koos verstuurt.

Een GO voor één handeling betekent geen toestemming voor volgende handelingen.

**Onderzoeken, ontwikkelen, committen, pushen, testen, certificeren en publiceren zijn afzonderlijke fasen.**

## 5. Bescherming van bestaande Homey-installaties

De app moet bestaande apparaten, capabilities en Flows behouden.

Daarom geldt:

- Gebruik nooit `--clean` zonder afzonderlijke toestemming.
- Verwijder of koppel apparaten niet opnieuw zonder toestemming.
- Voer geen Repair uit zonder toestemming.
- Reset geen appdata, stores of sessies zonder toestemming.
- Verwijder of hernoem geen bestaande capability-ID's zonder migratieonderzoek en toestemming.
- Verwijder of hernoem geen bestaande Flow-kaarten zonder onderzoek naar bestaande gebruikers.
- Vermijd wijzigingen die bestaande Advanced Flows kunnen verbreken.
- Behandel een normale app-update en een nieuwe apparaatkoppeling als verschillende testscenario's.

Controleer bij relevante wijzigingen altijd of bestaande apparaten en Flows behouden blijven.

Historische afwijkingen op Koos' eigen Homey mogen niet automatisch worden gecorrigeerd. Een achtergebleven capability betekent bijvoorbeeld niet dat deze zonder toestemming verwijderd mag worden.

## 6. Ziggo-authenticatie en MQTT

De app gebruikt authenticatie en MQTT-communicatie met Ziggo.

Dit zijn veiligheidskritische onderdelen.

### Authenticatie

- Bescherm bestaande sessies en refresh-tokens.
- Herhaal een onzekere tokenrefresh niet blind.
- Voorkom ongewenste Repair- of herpairingprocedures.
- Leg nooit wachtwoorden, tokens, cookies of sessiegeheimen vast in rapporten of commits.
- Onderzoek eerst de gevolgen van wijzigingen in sessieopslag en migratie.

### Normale MQTT-bediening

Normale afstandsbedieningscommando's moeten met `retain:false` worden verstuurd.

Wijzig dit gedrag niet zonder expliciet onderzoek en toestemming.

Gebruik geen blinde retries voor Power-commando's.

### MQTT-herstel

De handmatige procedure voor het verwijderen van mogelijk achtergebleven retained commando's is een uitzonderlijke herstelvoorziening.

Daarvoor gelden de volgende regels:

- Nooit automatisch uitvoeren.
- Nooit uitvoeren als onderdeel van een reguliere test.
- Nooit zonder expliciete toestemming van Koos.
- Nooit aannemen dat een broker-ACK bewijst dat een retained bericht daadwerkelijk is verwijderd.
- Nooit een onzekere herstelactie automatisch herhalen.
- Respecteer bestaande eenmalige herstelregistraties.
- Een eerdere herstelactie mag niet opnieuw worden uitgevoerd alleen omdat een nieuwe versie deze niet herkent.

**Belangrijk:** op Koos' eigen Next Mini is eerder een herstelactie uitgevoerd met v0.0.37. Die versie sloeg geen herstelregistratie op.

Ook bij een communitytester met een originele Ziggo Next is eerder een herstelactie uitgevoerd.

Voer op deze apparaten geen nieuwe herstelactie uit zonder een afzonderlijk, uitdrukkelijk besluit na risicoanalyse.

De hypothese dat retained Power-commando's onverwachte Power-wisselingen veroorzaken, is nog niet definitief bewezen.

## 7. Git en GitHub

Gebruik de bestaande Git-repository.

Maak geen nieuwe repository of ontwikkelkopie aan zonder toestemming.

### Branches

De gebruikelijke structuur is:

- `main`: officiële Live-release.
- `develop`: ontwikkel- en testbasis.
- `feature/*`: afzonderlijke ontwikkelingen.

Controleer altijd de actuele Git-status voordat je wijzigingen voorbereidt.

Veronderstel niet dat de lokale Git-referenties overeenkomen met de actuele GitHub-status.

### Commits

- Maak uitsluitend commits na toestemming.
- Gebruik Koos als bestaande Git-commitauteur.
- Voeg geen `Co-authored-by: Claude` of vergelijkbare attributie toe.
- Controleer de wijzigingen vóór het committen.
- Neem geen diagnostische privégegevens, tokens of lokale geheimen op.

### Pushes en merges

- Geen automatische pushes.
- Geen force-push zonder afzonderlijke, uitdrukkelijke toestemming.
- Geen automatische merges.
- Geen ongevraagde pull requests.
- Geen tags of GitHub Releases zonder toestemming.

Rapporteer na Git-wijzigingen de relevante branch en commit.

## 8. Athom en Homey App Store

De volgende handelingen vereisen ieder een afzonderlijk GO:

1. Lokaal installeren op Homey.
2. Publiceren naar Athom Test.
3. Indienen voor certificering.
4. Publiceren naar Live.

Voer deze stappen nooit automatisch achter elkaar uit.

### Certificering

Controleer vóór een eventuele certificeringsaanvraag de optie:

`Automatically publish after approval`

Deze optie mag niet ingeschakeld blijven wanneer Koos de publicatie naar Live zelf wil bepalen.

Het uitzetten van een vinkje op het formulier betekent niet noodzakelijk dat de instelling blijvend wordt opgeslagen. Controleer daarom de selectie op het moment van indienen.

Klik nooit zelfstandig op `Submit for Certification` of `Publish`.

## 9. Testbeleid

Test binnen de goedgekeurde scope.

Gebruik waar relevant:

- Bestaande automatische tests.
- `npm test`.
- Homey-appvalidatie.
- Broncodevergelijkingen.
- Regressietests.
- Praktijktests op een bestaande Homey-installatie.

Installaties, externe verbindingen en apparaatbediening vereisen afzonderlijke toestemming.

Een geslaagde automatische test bewijst niet automatisch dat een functie op een echte Ziggo Next en Next Mini correct werkt.

Maak onderscheid tussen:

- Geslaagd in een mock of simulatie.
- Geslaagd op Koos' Next Mini.
- Geslaagd op een originele Ziggo Next.
- Bevestigd door communitygebruikers.
- Nog niet getest.

### Handmatige tests

Begeleid Koos bij voorkeur met één teststap tegelijk.

Geef aan:

- Wat getest wordt.
- Welke handeling nodig is.
- Wat het verwachte resultaat is.
- Welke handelingen vermeden moeten worden.

Wacht op zijn testresultaat voordat je de volgende stap geeft.

Voer nooit zelf een risicovolle apparaat- of MQTT-actie uit omdat deze in een testplan staat.

## 10. Rapportage

Rapporteer na iedere opdracht:

1. Wat is onderzocht of uitgevoerd.
2. Welke bestanden of onderdelen betrokken waren.
3. Welke resultaten zijn bevestigd.
4. Welke hypotheses of onzekerheden overblijven.
5. Welke risico's zijn vastgesteld.
6. Of bestanden, Git, Homey of externe systemen zijn gewijzigd.
7. Welke vervolgstap wordt geadviseerd.

Maak duidelijk onderscheid tussen:

- **Bevestigd door broncode of Git.**
- **Bevestigd door een bestaand rapport.**
- **Bevestigd door een praktijktest.**
- **Hypothese.**
- **Onbekend of niet getest.**

Claim geen succesvolle test wanneer uitsluitend broncode is bekeken.

Claim geen actuele GitHub- of Athom-status wanneer alleen lokale informatie beschikbaar was.

## 11. Projectdocumentatie

De uitgebreide projectkennis staat in het Claude Project:

**Ziggo Next – Homey App**

Daarin bevinden zich overdrachtsdocumenten over:

- Projectachtergrond en architectuur.
- Technische ontwikkelgeschiedenis.
- Samenwerking en veiligheidsafspraken.
- Releaseplanning.
- Technische broncodecontrole.

Daarnaast kunnen lokaal bestaande ontwikkelrapporten aanwezig zijn.

Gebruik bij technische vragen eerst de meest recente relevante broncode en rapporten.

Een oudere conclusie mag worden herzien wanneer nieuw bewijs beschikbaar is. Leg dan uit waarom.

**Neem nooit aan dat de documenten uit Claude Chat automatisch beschikbaar zijn in een lokale Claude Code-sessie.**

Vraag om ontbrekende context wanneer deze essentieel is voor een veilige beslissing.

## 12. Communicatie

Communiceer standaard in het Nederlands.

Gebruik een heldere, directe en praktische stijl.

- Vermijd onnodig technisch jargon.
- Leg technische risico's begrijpelijk uit.
- Maak onderscheid tussen zekerheid en vermoeden.
- Overdrijf resultaten niet.
- Respecteer de bestaande afspraken en eerder genomen besluiten.

Voor communityberichten geldt:

- Wees transparant over bekende problemen.
- Vermeld duidelijk wanneer iets nog onderzocht wordt.
- Geef geen garanties die niet technisch zijn onderbouwd.
- Verstuur nooit berichten namens Koos zonder toestemming.

## 13. Belangrijkste uitgangspunt

De Ziggo Next-app is begonnen als hobbyproject, maar wordt inmiddels door een groeiende community gebruikt.

Daarom geldt:

**Betrouwbaarheid en behoud van bestaande functionaliteit gaan vóór de snelheid waarmee nieuwe functies worden uitgebracht.**

Onderzoek zorgvuldig, wijzig gecontroleerd, test binnen de afgesproken grenzen en laat de uiteindelijke beslissing altijd bij Koos.
