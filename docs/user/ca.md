# Guia d'ús de LibreHR

[Español](es.md) · [English](en.md)

Fes servir l'adreça de LibreHR que t'ha facilitat l'organització. La navegació mostra les seccions disponibles per al teu rol. Al mòbil, obre **Més** per accedir a les seccions que no caben a la barra.

## Iniciar sessió

Obre l'enllaç d'invitació per unir-te a l'organització. En acceptar-la, normalment la sessió s'inicia directament (un dispositiu de quiosc va a la pantalla del quiosc). Més endavant, entra amb el correu d'inici de sessió i la contrasenya o fes servir l'inici de sessió únic si l'organització l'ofereix. Introdueix el codi de l'aplicació d'autenticació quan se't demani. Si has perdut l'accés, utilitza l'enllaç per restablir la contrasenya a la pantalla d'inici de sessió. Si has perdut l'autenticador i els codis de recuperació, demana a un administrador que et restableixi l'autenticació en dos passos des del teu perfil; després entra amb la contrasenya i torna-la a configurar. Per tancar la sessió a tots els altres dispositius, obre **Configuració > Seguretat i 2FA** i tria **Tanca les altres sessions**.

Si el compte permet confirmar la contrasenya actual, obre el **Menú del compte** i tria **Canvia l'adreça d'inici de sessió**. Introdueix la nova adreça i la contrasenya actual. LibreHR envia l'enllaç de confirmació a la nova adreça i un avís a l'antiga. Fes servir l'enllaç en el termini d'una hora i amb la sessió del mateix compte iniciada. Si s'obre en un altre navegador, inicia sessió amb l'adreça actual i torna a obrir l'enllaç. Un cop confirmat el canvi, inicia sessió amb la nova adreça i crea tokens d'accés personal nous si et calen. L'adreça de contacte de recursos humans es gestiona per separat.

## Registrar la jornada

1. Obre **Jornada** i selecciona **Fitxar Entrada** quan comencis a treballar.
2. Selecciona **Iniciar Pausa** quan facis una pausa i **Reanudar Jornada** quan tornis a treballar.
3. Selecciona **Fitxar Sortida** quan acabis. Comprova l'estat després de cada acció. Si apareix un error, comprova l'estat abans de repetir l'acció.
4. Revisa els registres de cada dia. Els dies sense fitxatge de sortida apareixen marcats. Per corregir un fitxatge, obre la pàgina de correccions des de **Jornada**, tria el fitxatge erroni a **Fitxatge que es corregeix** (o deixa-ho en afegir un fitxatge que falta), indica l'hora proposada i explica el canvi. La sol·licitud queda pendent d'aprovació; un cop aprovada, la nova hora substitueix l'original als teus totals i l'original es conserva al registre.

LibreHR només accepta un fitxatge coherent amb el teu estat actual: no pots fitxar l'entrada dues vegades ni fitxar l'entrada durant una pausa. En un quiosc compartit, fes servir **Fi pausa** quan tornis a la feina; la pantalla de confirmació mostra què s'ha registrat i el teu nou estat. Si es rebutja un fitxatge, el quiosc diu per què: un identificador o PIN incorrectes, massa intents fallits (amb quant cal esperar), cap connexió de xarxa, o un quiosc que ja no té la sessió iniciada i que un administrador ha de tornar a iniciar.

Si LibreHR no està disponible, pots tornar a obrir l'aplicació instal·lada o visitar Inici o Temps amb el mateix navegador i fitxar sense connexió. Obre LibreHR amb connexió primer perquè el navegador pugui preparar la pantalla i comprovar l'estat del fitxatge. L'estat està disponible sense connexió durant les 24 hores posteriors a l'última comprovació correcta. Els fitxatges desats es queden en aquest dispositiu fins que tornis a Temps amb connexió i amb el mateix compte.

## Sol·licitar vacances o permisos

Obre **Vacances**, consulta el saldo del tipus de permís corresponent i selecciona **Sol·licitar Permís**. Tria el tipus i les dates. Si el formulari ho permet, pots sol·licitar mig dia. Selecciona **Enviar Sol·licitud** i consulta l'estat a la llista de les teves sol·licituds. Si et canvien els plans, fes servir l'opció de cancel·lar de la sol·licitud.

El calendari de l'equip mostra les absències que pots consultar. El detall depèn de la relació que tinguis amb la persona i del teu rol.

## Revisar sol·licituds

Si tens permisos d'aprovació, obre **Aprovacions** per veure les sol·licituds de permís i les correccions de jornada pendents que pots resoldre. Llegeix-ne els detalls abans d'aprovar-les o rebutjar-les. Indica el motiu quan en rebutgis una. Si una altra persona ja l'ha resolt, actualitza la safata per veure què queda pendent.

## Consultar documents i tasques

Obre **Documents** per veure els fitxers compartits amb tu, incloses les nòmines que hi hagi pujat l'organització. Selecciona **Descarrega** per desar el fitxer actual. Els administradors poden obrir l'**Historial de versions** d'un document per pujar una versió nova o descarregar-ne una d'anterior. A **Acollida**, si està disponible, obre la llista de tasques per consultar els terminis i actualitzar les que tinguis assignades. Fes servir la campana per veure les notificacions de sol·licituds, documents i tasques.

## Administrar l'organització

Fes servir **Equip** per gestionar les fitxes del personal i **Configuració** per a les invitacions, les polítiques de permisos i altres ajustos. Configura les dates d'ocupació i els horaris abans de fer servir els totals de jornada. A **Informes**, selecciona les dates de l'informe de plantilla o del resum de recursos humans. Per exportar dades mensuals de jornada i absències, tria el mes i descarrega un CSV o XLSX. Consulta les guies d'[allotjament propi](../guides/self-hosting.md), [horaris i cobertura](../guides/schedules-and-coverage.md) i [exportacions de jornada](../guides/time-exports.md) per configurar la instància i preparar exportacions.
