:op kind #1 = kind #4 = ~ [ len #9 L [ text q R ] ] #0 ;
:take op = [ next #1 | #0 ] ;
:expect take #0 = [ #10 fail ] ;
:name kind #1 = #0 = [ #11 fail ] text next ;

:skipitem
 kind #5 = [ next #7d skipto resume R ]
 op #28 = [ next #29 skipto next R ]
 op #5b = [ next #5d skipto next R ]
 op #7b = [ next #7d skipto next R ]
 next
;

:skipto !t ( op @t = [ R ] kind #0 = [ #12 fail ] skipitem #1 ) ;

:annotation
 #3a take #0 = [ R ] #0 !d
 (
  op !t kind #0 = [ #13 fail ]
  @d #0 = [
   @t #3d = @t #2c = ~ @t #29 = ~ @t #7b = ~ @t #3b = ~ @t #736465656e = ~ @t #73657375 = ~ [ R ]
  ]
  @t #3c = [ @d #1 + !d ]
  @t #3e = [ @d #1 - !d ]
  @t #3e3e = [ @d #2 - !d ]
  next #1
 )
;

:module G #80 + q ;
:scope G #88 + q ;
:slot G #90 + q D #1 + G #90 + s ;
:symkind #10 + q ;
:symval #18 + q ;

:lookup
 !n !m @n #10 - q !p
 (
  @p #0 = [ #0 R ]
  @p #8 + q @m = [ @p R ] @p q !p #1
 )
;

:define
 !k !n #40 alloc !p
 @n #10 - q @p s @p @n #10 - s module @p #8 + s
 @k @p #10 + s @n @p #28 + s @p
;

:local
 define !p slot !i @i @p #18 + s scope @p #30 + s @p G #88 + s @i
;

:bind #1 local ;

:unscope
 !z
 (
  scope !p @p @z = [ R ]
  @p q @p #28 + q #10 - s @p #30 + q G #88 + s #1
 )
;

:declarationend
 (
  kind #0 = [ R ] op !t
  @t #65707974 = @t #6e6f6974636e7566 = ~ @t #74736e6f63 = ~ [ R ]
  skipitem #1
 )
;

:parameters
 !p #28 expect #0 !i #0 !m
 #29 take [ R ]
 (
  #74756d take [ #1 @i < @m ~ !m ] name P annotation @i #1 + !i
  #2c take [ op #29 = #0 = | #0 ]
 )
 #29 expect @m @p #20 + s @i @p #38 + s
;

:headers
 (
  kind #0 = [ R ]
  #65707974 take [ name P declarationend |
   #6e6f6974636e7566 take [ #3 | #74736e6f63 expect #4 ] !k
   name !n @n @k define !p
   @n module = @n q #6e69616d = & [ mtentry | mtlabel ] @p #18 + s
   @k #3 = [ @p parameters annotation #7b skipto skipitem | declarationend ]
  ]
  #3b take P #1
 )
;

:body
 pos !a module name lookup !p @p symval mtplace #0 G #90 + s
 @p symkind #4 = [ #0 mtenter annotation #3d expect expr mtleave #0 mtframe R ]
 @p #38 + q mtenter #28 expect
 #29 take #0 = [
  (
   #74756d take [ #2 | #1 ] !k name @k local P annotation
   #2c take [ op #29 = #0 = | #0 ]
  ) #29 expect
 ]
 op #3a = !r annotation #7b skipto next
 @r op #7d = & [
  @a siteat module D #8 - q mtstr @p #28 + q D #8 - q mtstr &rtempty mtrt
 ]
 sycontents #0 mtlit G #90 + q mtframe #0 unscope
;

:bodies
 (
  kind #0 = [ R ]
  #65707974 take [ name P declarationend | next body ]
  #3b take P #1
 )
;

:parse
 #0 !i
 (
  @i filename !m #1 @m #18 - s @m G #80 + s @i usefile headers
  @i #1 + !i @i nfiles L
 )
 #0 !i
 (
  @i filename G #80 + s @i usefile bodies @i #1 + !i @i nfiles L
 )
;
