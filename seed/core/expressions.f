:reference
 !p @p symkind #1 = [ @p symval mtref R ]
 @p symkind #2 = [ @p symval mtget R ] #20 fail
;

:arguments
 !m @m !u #28 expect #29 take [ R ]
 (
  @m #1 & [ module name lookup !p @p #0 = [ #21 fail ] @p reference | expr @u [ &rtshare mtrt ] ]
  @m #1 > !m #2c take [ op #29 = #0 = | #0 ]
 ) #29 expect
;

:invoke
 !p @p symkind #3 L [ @p reference #1 R ]
 @p symkind #3 = [ @p #20 + q arguments ] @p symval mtcall #0
;

:method
 !m
 @m #746567 = [ &rtget R ]
 @m #746573 = [ &rtset R ]
 @m #68737570 = [ &rtpush R ]
 @m #706f70 = [ &rtpop R ]
 @m #65646f4372616863 = [ &rtcharcode R ]
 @m #6563696c73 = [ &rtslice R ]
 @m #7379656b = [ &rtkeys R ]
 @m #6957737472617473 = [ &rtstarts R ]
 @m #664f7865646e69 = [ &rtindexof R ]
 @m #6e696f6a = [ &rtjoin R ]
 @m #6574656c6564 = [ &rtdelete R ]
 @m #736168 = [ &rthas R ]
 #22 fail
;

:builtin
 !k
 @k #676e69727453 = [ #2e take [ name q #726168436d6f7266 = #0 = [ #23 fail ] &rtfromchar | &rtshow ] R ]
 @k #746e496573726170 = [ &rtparse R ]
 @k #73656c6966 = [
  #2e expect #64616572 take [ &rtread R ] #6574697277 take [ &rtwrite R ]
  name q #6f72506574697277 = #0 = [ #23 fail ] &rtprogram R
 ]
 @k #6e6565726373 = [ #2e expect #746e697270 take [ &rtprint R ] #726f727265 expect &rterror R ]
 #23 fail
;

:named
 name !n module @n lookup !p
 @p [ @p symkind #3 L [ @p invoke R ] ]
 @n #18 - q op #2e = & [
  next @n name lookup !p @p #0 = [ #24 fail ] @p invoke R
 ]
 @p [ @p invoke R ]
 @n q builtin #0 arguments mtrt #0
;

:trail
 !r
 (
  #5b take [
   G #68 + q !i expr #5d expect @i siteat @r [ &rtindexref | &rtindex ] mtrt
  | #2e take [
   name !n @n q !k
   op #28 = [
    @r [ mtload #0 !r ] G #68 + q !i #0 arguments @i siteat @k method mtrt
   | @k #6874676e656c = @k #657a6973 = ~ [
    @r [ mtload #0 !r ] site &rtlen mtrt
   |
    @n G - mtlit site @r [ &rtfieldref | &rtfield ] mtrt
   ] ]
  | @r R ] ] #1
 )
;

:action
 named trail #0 = [ mtdrop R ]
 #3d take [ expr &rtshare mtrt mtstore R ]
 mtdup mtload
 #2b2b take [ #1 mtint &rtadd mtrt mtstore R ]
 #3d2b take [ &rtadd | #3d2d take [ &rtsub | #3d2a expect &rtmul ] ]
 expr mtrt mtstore
;

:arraylit
 &rtlist mtrt #5d take [ R ]
 ( expr &rtappend mtrt #2c take [ op #5d = #0 = | #0 ] ) #5d expect
;

:recordlit
 &rtrecord mtrt #7d take [ R ]
 (
  name G - mtlit #3a expect expr &rtinsert mtrt
  #2c take [ op #7d = #0 = | #0 ]
 ) #7d expect
;

:template
 text len mtstr
 (
  kind #5 = [
   next expr &rtshow mtrt &rtadd mtrt op #7d = #0 = [ #25 fail ]
   resume text len mtstr &rtadd mtrt #1
  | #0 ]
 ) next
;

:mutating
 (
  op #5b = [ skipitem |
   #2e take #0 = [ #0 R ] op !t next
   op #28 = [ @t #706f70 = @t #746573 = ~ @t #68737570 = ~ @t #6574656c6564 = ~ R ]
  ] #1
 )
;

:readplace
 op #2e = op #5b = ~ [
  pos !p mutating !m @p rewind @m [ #1 trail [ mtload ] R ]
 ]
 mtload
;

:atom
 kind #2 = [ val mtint next R ]
 kind #3 = [ text len mtstr next R ]
 kind #5 = [ template R ]
 #65757274 take [ #1 mtbool R ] #65736c6166 take [ #0 mtbool R ]
 #6c6c756e take [ #0 mtlit R ] #656e6f6e take [ #0 mtlit R ]
 #77656e take [ #70614d expect #28 expect #29 expect &rtmap mtrt R ]
 #28 take [ expr #29 expect R ] #5b take [ arraylit R ] #7b take [ recordlit R ]
 named [ readplace ]
;

:primary
 #21 take [ primary &rtnot mtrt R ] #2d take [ primary &rtneg mtrt R ]
 atom #0 trail P
;
