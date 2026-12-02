# Vuorotaulu – siivousyrityksen sijaissuunnittelun minidemo

**Kokeile selaimessa: https://ariesprime.github.io/kotova-vuorotaulu/** (ei asennusta)

Selaimessa toimiva demo vuorosuunnittelijalle. Kolmen viikon siivoukset näkyvät yhtenä tauluna. Kun työntekijä ilmoittaa sairastumisesta, hänen työnsä siirtyvät avoimiksi, ja sovellus suosittelee jokaiseen sijaista ja perustelee suosituksensa. Jos kukaan ei sovi sellaisenaan, sovellus ehdottaa poikkeusta (ylityö tai aloitusajan siirto asiakkaan sallimassa ajassa) tai muuta ratkaisua.

Kaikki tiedot ovat kuvitteellisia: henkilöt, asiakkaat, kaupunginosat ja koordinaatit. Sovelluksella ei ole yhteyksiä ulkoisiin järjestelmiin. Tila tallentuu vain käyttäjän omaan selaimeen (localStorage).

## Käynnistys

Sovellus on pelkkiä staattisia tiedostoja, eikä käännösvaihetta ole. Paikallisesti se tarvitsee palvelimen, koska selain ei lataa JSON-tiedostoja suoraan levyltä:

```
npm start              # tai: python -m http.server 5173
```

Avaa http://localhost:5173. Testit: `npm test` (Node 20+, ei riippuvuuksia).

## Kokeile näin (2 min)

Demon "tänään" on keskiviikko 9.12.2026 ja kello 07:15.

1. Avaa **Maija Koskinen** nimestä, paina *Tee sairasilmoitus* ja valitse Ke–Pe. 11 työtä siirtyy avoimiksi taulun ylimpään riviin, ja ilmoituksesta voi perua koko sairausjakson yhdellä *Kumoa*-painalluksella.
2. Avaa punainen avoin työ. Ikkuna näyttää suositellut sijaiset pisteineen ja perusteluineen: tuttu kohde, läheinen työ samana päivänä, sopiiko väliin, viikkotunnit, varahenkilö ja asiakaspalaute. *Seuraava avoin* vie suoraan seuraavaan avoimeen työhön.
3. Avaa **Lakitoimisto Virta & Co (Ke)**. Avain on vain kahdella, eikä kumpikaan ehdi alkuperäiseen aikaan. Sovellus ehdottaa poikkeusta: Mikko, jos aloitus siirretään klo 09:00 asiakkaan sallimassa ikkunassa.
4. Anna **Torikulma Ke** Leenalle ja avaa sitten **Torikulma To**. Leena ylittäisi viikkorajansa, ja ylityö vaatii kirjatun syyn.
5. **Torikulma Pe**: kukaan ei voi ottaa työtä (on Leenan vapaapäivä). Siirrä työ toiselle päivälle tai kirjaa, että asiakkaalle on ilmoitettu.
6. *Täytä avoimet* tekee ehdotuksen kaikkiin avoimiin töihin. Mitään ei tallenneta ennen hyväksyntää.
7. *Uusi siivouspyyntö* käyttää samaa suosittelua uudelle työlle. Tarjolla ovat vain asiakkaan sallimat ajat, joina kohteessa ei ole jo käyntiä.

Kaikki toimenpiteet kirjautuvat tapahtumalokiin, ja viimeisimmän voi perua ilmoituksen *Kumoa*-painikkeella. *Palauta demo alkutilaan* nollaa kaiken.

## Näkymät

- **Viikko** on yksi yhtenäinen taulu viikoista 49–51 (ma–pe, viikkojen välissä rako).
  - **Siirtyminen:** tänään on avattaessa taulun keskellä, ja koko ma–pe näkyy. Taulua voi vetää vapaasti sivuttain hiirellä, kosketuslevyllä tai Shift + rullalla. ‹ › keskittävät edellisen tai seuraavan päivän, « » näyttävät edellisen tai seuraavan viikon ja *Tänään* palauttaa tämän päivän keskelle.
  - **Viikkoon sidotut tiedot:** viikkotunnit nimien alla, alaotsikko ja työntekijän tiedot seuraavat taulun keskellä olevaa viikkoa.
  - **Tiheys:** *Nimet* näyttää työt kellonaikoineen, *Aikajana* sopii suurelle henkilöstölle.
- **Päivänäkymä** aukeaa päivän otsikosta tai *Päivä*-painikkeesta. Työt ovat aikajanalla todellisilla kellonajoillaan, ja nykyhetki näkyy pystyviivana. Puhelimella päivänäkymä on lista.
- **Työntekijän tiedot** aukeavat nimestä: viikon työt ja tunnit, pätevyydet, tutuimmat kohteet ja uusi asiakaspalaute. Sairasilmoitus tehdään täältä.
- **Merkit** selittää taulun merkinnät. Pieni piste kertoo, että työtä on muutettu: tekijänä on sijainen, aika on siirretty, kyseessä on ylityö tai uusi pyyntö.
- **Menneet päivät** ovat haaleampia ja vain luettavissa. Työstä näkyy, tehtiinkö se ja mitä asiakas sanoi.
- **Yksittäisen työn** voi vapauttaa avaamalla sen (*Vapauta tämä työ*), jolloin tekijän muut työt pysyvät ennallaan.

Valmiina on historiaa ja suunnitelmia:

- Jari oli sairaana to 3.12., ja sijaiset hoitivat hänen työnsä.
- Hannan maanantain työ jäi tekemättä.
- Sanna on lomalla viikolla 51. Sijaiset on sovittu, mutta kaksi iltatyötä jää tekemättä.

## Miten suositus toimii

1. **Ehdottomat ehdot** karsivat:
   - sairaus tai loma
   - vapaapäivä
   - puuttuva avain tai osaaminen
   - päällekkäisyys, siirtymäaika mukaan lukien
   - viikkotuntiraja, joka lasketaan kunkin viikon töistä
2. **Poikkeuksella mahdollisia** ovat ylityö (syy pakollinen) ja aloitusajan siirto asiakkaan sallimassa aikaikkunassa, kun kohteessa ei ole silloin muuta käyntiä. Avainta tai osaamista ei voi ohittaa.
3. **Pisteytys 0–100:**
   - tuttu kohde 30
   - läheinen työ samana päivänä 25
   - viikkotunteja jäljellä 15
   - sopii töiden väliin 10
   - asiakkaan varahenkilö 10
   - asiakaspalaute 10

   Palautteella on tarkoituksella pieni paino, jottei suositus perustu pääosin yhteen arvosanaan.
4. **Täytä avoimet** ratkaisee ensin työt, joihin on vähiten vaihtoehtoja (ahne algoritmi), ettei paras tekijä kulu helppoihin töihin.

Kaavat:

- **Asiakaspalaute** on tallennettu pitkän aikavälin arvio painotettuna kuin 20 arviota, johon lisätään menneiden päivien uudet arviot. Yksi arvio liikuttaa sitä siis vain vähän.
- **Siirtymäaika** = etäisyys × 1,3 (mutkat) / 25 km/h + 5 min.

## Tietosuoja

Demossa ei ole oikeita henkilötietoja. Sairaudesta tallennetaan vain poissaolopäivä, ei syytä tai muuta terveystietoa; oikeassa järjestelmässä periaate olisi sama. Asuinpaikkana näytetään vain lähin kaupunginosa.

## Rakenne

```
index.html        sivun runko ja dialogit
style.css         ulkoasu
js/logic.js       suosittelu, säännöt ja tilamuutokset: puhtaat funktiot ilman DOMia, testattu
js/app.js         käyttöliittymä: piirtää taulun ja dialogit tilasta, muutokset kulkevat log() + render() -kautta
data/             kuvitteelliset työntekijät (11), kohteet (19) ja toistuvat sopimukset (30)
assets/fonts/     Nunito Sans (SIL Open Font License)
test/             Node-testit: datan eheys, demoskenaariot, viikkotunnit, aloitustila
```

Ei rajattu mukaan: kirjautuminen, palvelin ja tietokanta, usean käyttäjän yhtäaikainen muokkaus, viestien lähetys sijaiselle tai asiakkaalle, työntekijän oma mobiilinäkymä.
